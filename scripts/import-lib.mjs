import {readFile,copyFile,mkdir,unlink} from 'node:fs/promises';
import {createReadStream,constants} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {validateObject} from '../server/storage.js';
const inventory=JSON.parse(await readFile(new URL('../db/source-inventory.json',import.meta.url),'utf8'));
const tables=[...new Set(inventory.columns.map(c=>c.table_name))];
const quote=x=>'"'+x.replaceAll('"','""')+'"';
const normalize=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,23);
export function rewriteValue(value,sourceOrigin){
 if(typeof value==='string')return value.replaceAll(sourceOrigin+'/storage/v1/object/public/','/files/');
 if(Array.isArray(value))return value.map(v=>rewriteValue(v,sourceOrigin));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,rewriteValue(v,sourceOrigin)]));
 return value;
}
export function assignUsernames(snapshot){
 const used=new Set(),profiles=new Map(snapshot.tables.profiles.map(p=>[p.id,p]));
 return snapshot.users.map((user,index)=>{
  const profile=profiles.get(user.id);
  const existing=profile?.username||user.metadata?.username;
  const base=/^[a-z0-9_]{3,30}$/.test(existing||'')?existing:normalize(profile?.full_name)||'usuario';
  let name=base.length<3?'usr_'+base:base;
  for(let n=1;used.has(name);n++){const suffix='_'+n;name=base.slice(0,30-suffix.length)+suffix;}
  used.add(name);return {...user,metadata:{...user.metadata,username:name,full_name:profile?.full_name||user.metadata?.full_name||name}};
 });
}
export async function importSnapshot(conn,directory,uploadDir){
 const snapshot=JSON.parse(await readFile(path.join(directory,'snapshot.json'),'utf8'));
 if(snapshot.format!==1||!Array.isArray(snapshot.users)||!Array.isArray(snapshot.files)||new URL(snapshot.sourceOrigin).protocol!=='https:')throw new Error('Snapshot inválido.');
 for(const t of tables)if(!Array.isArray(snapshot.tables[t]))throw new Error('Tabela ausente: '+t);
 const copied=[];
 try{
  await conn.query('BEGIN');await conn.query('SET CONSTRAINTS ALL DEFERRED');
  for(const t of tables){
   const r=await conn.query('SELECT EXISTS(SELECT 1 FROM public.'+quote(t)+') AS present');
   if(r.rows[0].present)throw new Error('Importação exige banco local vazio: '+t);
  }
  if((await conn.query('SELECT EXISTS(SELECT 1 FROM local_auth.users) AS present')).rows[0].present)throw new Error('Importe antes de criar usuários locais.');
  const users=assignUsernames(snapshot), userIds=new Set(users.map(u=>u.id));
  for(const user of users){
   if(!user.email)throw new Error('Conta sem e-mail: defina um e-mail antes da migração.');
   await conn.query('INSERT INTO local_auth.users(id,email,password_hash,metadata,created_at,is_active,disabled_until) VALUES($1,$2,$3,$4,$5,$6,$7)',[user.id,user.email.toLowerCase(),user.password_hash||null,rewriteValue(user.metadata,snapshot.sourceOrigin),user.created_at,!!user.email_confirmed_at&&!user.deleted_at,user.banned_until||null]);
  }
  for(const table of tables){
   const columns=inventory.columns.filter(c=>c.table_name===table).map(c=>c.name);
   for(const original of snapshot.tables[table]){
    const row=rewriteValue(original,snapshot.sourceOrigin);
    const keys=columns.filter(k=>Object.hasOwn(row,k));
    const conflict=table==='profiles'?' ON CONFLICT(id) DO UPDATE SET '+keys.filter(k=>k!=='id').map(k=>quote(k)+'=excluded.'+quote(k)).join(','):'';
    await conn.query('INSERT INTO public.'+quote(table)+' ('+keys.map(quote).join(',')+') VALUES ('+keys.map((_,i)=>'$'+(i+1)).join(',')+')'+conflict,keys.map(k=>row[k]));
   }
  }
  await mkdir(uploadDir,{recursive:true,mode:0o700});
  for(const file of snapshot.files){
   validateObject(file.bucket,file.path);
   if(!/^[a-f0-9-]{36}$/.test(file.disk_name)||!Number.isSafeInteger(file.size)||file.size<0)throw new Error('Arquivo inválido.');
   const source=path.join(directory,'files',file.disk_name),destination=path.join(uploadDir,file.disk_name);
   let size=0;const hash=createHash('sha256');for await(const chunk of createReadStream(source)){size+=chunk.length;hash.update(chunk);}
   if(size!==file.size||hash.digest('hex')!==file.sha256)throw new Error('Arquivo corrompido na exportação.');
   await copyFile(source,destination,constants.COPYFILE_EXCL);copied.push(destination);
   await conn.query('INSERT INTO local_auth.files(bucket,path,disk_name,owner_id,mime,size) VALUES($1,$2,$3,$4,$5,$6)',[file.bucket,file.path,file.disk_name,userIds.has(file.owner_id)?file.owner_id:null,file.mime,file.size]);
  }
  for(const col of inventory.columns.filter(c=>c.identity_kind)){
   await conn.query('SELECT setval(pg_get_serial_sequence($1,$2),(SELECT coalesce(max('+quote(col.name)+'),0)+1 FROM public.'+quote(col.table_name)+'),false)',['public.'+col.table_name,col.name]);
  }
  await conn.query('UPDATE public.content_posts p SET favorites_count=(SELECT count(*) FROM public.user_post_favorites f WHERE f.post_id=p.id)');
  await conn.query('COMMIT');
  return {users:users.length,tables:tables.length,files:snapshot.files.length,accountsWithoutPassword:users.filter(u=>!u.password_hash).length};
 }catch(error){await conn.query('ROLLBACK');for(const file of copied)await unlink(file).catch(()=>{});throw error;}
}
