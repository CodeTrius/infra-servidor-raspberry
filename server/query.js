import { readFileSync } from 'node:fs';
import { assert, HttpError } from './errors.js';
export const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url)));
const own = (o,k) => Object.hasOwn(o,k);
const ident = value => { assert(typeof value === 'string' && /^[a-z_][a-z0-9_]*$/i.test(value), 'Identificador inválido.'); return '"' + value + '"'; };
const column = (table, key) => { assert(catalog[table]?.columns.includes(key), 'Coluna não permitida.'); return ident(key); };
function splitFields(text) {
  let level=0, start=0, result=[];
  for(let i=0;i<text.length;i++){
    if(text[i]==='(') level++;
    if(text[i]===')') level--;
    assert(level>=0 && level<=4,'Seleção inválida.');
    if(text[i]===',' && level===0){result.push(text.slice(start,i));start=i+1;}
  }
  assert(level===0,'Seleção inválida.');
  result.push(text.slice(start)); return result.map(v=>v.trim()).filter(Boolean);
}
function projection(table, fields, alias, depth=0) {
  assert(typeof fields==='string' && fields.length<=4000 && depth<=3,'Seleção inválida.');
  const pairs=new Map();
  for(const field of splitFields(fields)){
    if(field==='*'){for(const key of catalog[table].columns) pairs.set(key, alias+'.'+ident(key));continue;}
    if(field.includes('(')){
      const m=field.match(/^(?:([a-z_][a-z0-9_]*):\s*)?([a-z_][a-z0-9_]*)(?:!([a-z_][a-z0-9_]*))?\((.*)\)$/is);
      assert(m,'Relação inválida.');
      const [,label,target,hint,inner]=m;
      const rel=catalog[table].relations[target];
      assert(rel && (!hint || hint===rel.column), 'Relação não permitida.');
      const next='r'+depth;
      pairs.set(label||target, '(SELECT '+projection(target,inner,next,depth+1)+' FROM public.'+ident(target)+' '+next+' WHERE '+next+'.'+ident(rel.targetColumn)+'='+alias+'.'+ident(rel.column)+' LIMIT 1)');
    }else pairs.set(field,alias+'.'+column(table,field));
  }
  assert(pairs.size>0 && pairs.size<=40,'Seleção vazia ou extensa.');
  return 'jsonb_build_object('+[...pairs].map(([key,value])=>"'"+key+"',"+value).join(',')+')';
}
export function compileQuery(input) {
  assert(input && typeof input==='object','Consulta inválida.');
  const {table,action='select',filters=[],orders=[],single=null}=input;
  assert(typeof table==='string' && own(catalog,table),'Tabela não permitida.');
  assert(['select','insert','update','delete','upsert'].includes(action),'Operação não permitida.');
  assert(Array.isArray(filters) && filters.length<=40 && Array.isArray(orders) && orders.length<=5);
  assert([null,'single','maybeSingle'].includes(single));
  const values=[], bind=value=>{values.push(value);return '$'+values.length;};
  function condition(f) {
    assert(f && typeof f==='object');
    if(f.op==='or'){
      // Only the publication condition used by this application is supported.
      assert(typeof f.value==='string' && /^publish_at\.is\.null,publish_at\.lte\./.test(f.value),'Filtro OR não permitido.');
      const date=f.value.slice('publish_at.is.null,publish_at.lte.'.length);
      assert(Number.isFinite(Date.parse(date)) && date.length<40);
      column(table,'publish_at');
      return '(t.publish_at IS NULL OR t.publish_at<='+bind(date)+')';
    }
    const c='t.'+column(table,f.column);
    if(f.op==='is'||f.op==='not'){
      assert(f.value===null && (!f.operator||f.operator==='is'));
      return c+(f.op==='not'?' IS NOT NULL':' IS NULL');
    }
    if(f.op==='in'){
      assert(Array.isArray(f.value) && f.value.length<=2000);
      return f.value.length?c+' IN ('+f.value.map(bind).join(',')+')':'false';
    }
    const operators={eq:'=',neq:'<>',gt:'>',gte:'>=',lt:'<',lte:'<='};
    assert(own(operators,f.op),'Filtro não permitido.');
    return c+operators[f.op]+bind(f.value);
  }
  const where=filters.length?' WHERE '+filters.map(condition).join(' AND '):'';
  const returning=input.returning!==false && (action==='select'||!!input.returning);
  const project=projection(table,input.fields||'*','t');
  const sort=orders.length?' ORDER BY '+orders.map(o=>'t.'+column(table,o.column)+(o.ascending===false?' DESC':' ASC')+(o.nullsFirst===true?' NULLS FIRST':' NULLS LAST')).join(','):'';
  const limit=input.limit??10000, offset=input.offset??0;
  assert(Number.isInteger(limit)&&limit>=0&&limit<=10000&&Number.isInteger(offset)&&offset>=0&&offset<=1000000,'Paginação inválida.');
  if(action==='select'){
    return {sql:'SELECT '+project+' AS item FROM public.'+ident(table)+' t'+where+sort+' LIMIT '+limit+' OFFSET '+offset,
      values,countSql:input.count?'SELECT count(*)::integer AS count FROM public.'+ident(table)+' t'+where:null,
      head:!!input.head,single,action,returning:true};
  }
  let mutation;
  if(action==='update'||action==='delete'){
    assert(filters.length>0,'Alterações em lote exigem filtro.');
    if(action==='delete') mutation='DELETE FROM public.'+ident(table)+' t'+where;
    else {
      assert(input.payload && !Array.isArray(input.payload));
      const entries=Object.entries(input.payload);
      assert(entries.length>0 && entries.length<=30);
      mutation='UPDATE public.'+ident(table)+' t SET '+entries.map(([k,v])=>column(table,k)+'='+bind(v)).join(',')+where;
    }
  }else{
    const rows=Array.isArray(input.payload)?input.payload:[input.payload];
    assert(rows.length>0&&rows.length<=100&&rows[0]&&typeof rows[0]==='object');
    const keys=Object.keys(rows[0]); assert(keys.length>0&&keys.length<=30);
    keys.forEach(k=>column(table,k));
    for(const row of rows) assert(row&&Object.keys(row).length===keys.length&&keys.every(k=>own(row,k)));
    mutation='INSERT INTO public.'+ident(table)+' ('+keys.map(ident).join(',')+') VALUES '+rows.map(row=>'('+keys.map(k=>bind(row[k])).join(',')+')').join(',');
    if(action==='upsert'){
      const allowed={user_content_progress:'user_id,post_id',tool_visibility:'tool_slug'};
      assert(allowed[table]&&input.onConflict===allowed[table],'Conflito não permitido.');
      const conflict=input.onConflict.split(',');
      const updates=keys.filter(k=>!conflict.includes(k));
      assert(updates.length);
      mutation+=' ON CONFLICT ('+conflict.map(ident).join(',')+') DO UPDATE SET '+updates.map(k=>ident(k)+'=excluded.'+ident(k)).join(',');
    }
  }
  return {sql:returning?'WITH changed AS ('+mutation+' RETURNING *) SELECT '+project+' AS item FROM changed t':mutation,
    values,head:false,single,action,returning};
}
export async function executeQuery(conn,input){
  const q=compileQuery(input);
  let count=null;
  if(q.countSql) count=(await conn.query(q.countSql,q.values)).rows[0].count;
  const result=q.head?{rows:[]} : await conn.query(q.sql,q.values);
  let data=q.head||!q.returning?null:result.rows.map(r=>r.item);
  if(q.single && !q.head){
    if(data.length>1 || (q.single==='single' && data.length!==1)) throw new HttpError(406,'Esperado um único registro.','PGRST116');
    data=data[0]??null;
  }
  return {data,error:null,count};
}
const rpcs={
 increment_post_view:{args:['p_post_id'],types:['integer'],scalar:true},
 toggle_favorite:{args:['post_id_to_toggle','user_id_to_check'],types:['integer','uuid'],scalar:true,auth:true},
 increment_weekly_focus_seconds:{args:['p_area_category_id','p_increment_seconds','p_week_start'],types:['bigint','integer','date'],auth:true},
 get_daily_view_counts:{args:['days_limit'],types:['integer'],admin:true},
 get_most_viewed_posts:{args:['limit_count'],types:['integer'],admin:true},
 get_series_post_counts:{args:[],types:[],admin:true},
 get_monthly_post_counts:{args:[],types:[],admin:true},
};
export async function executeRpc(conn,name,params={},user){
  assert(own(rpcs,name),'Função não permitida.');
  const spec=rpcs[name];
  assert(Object.keys(params).every(k=>spec.args.includes(k))&&spec.args.every(k=>own(params,k)),'Parâmetros inválidos.');
  if(spec.auth||spec.admin)assert(user,'Entre na sua conta.',401);
  if(spec.admin)assert((await conn.query('SELECT public.is_admin() AS ok')).rows[0].ok,'Acesso restrito.',403);
  if(name==='get_daily_view_counts')assert(Number.isInteger(params.days_limit)&&params.days_limit>=1&&params.days_limit<=366);
  if(name==='get_most_viewed_posts')assert(Number.isInteger(params.limit_count)&&params.limit_count>=1&&params.limit_count<=100);
  const call='public.'+ident(name)+'('+spec.args.map((_,i)=>'$'+(i+1)+'::'+spec.types[i]).join(',')+')';
  const result=await conn.query(spec.scalar?'SELECT '+call+' AS value':'SELECT * FROM '+call,spec.args.map(k=>params[k]));
  return {data:spec.scalar?(name==='increment_post_view'?null:result.rows[0].value):result.rows,error:null};
}
