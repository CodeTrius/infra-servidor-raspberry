import express from 'express';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { installAuth } from './auth.js';
import { installStorage } from './storage.js';
import { executeQuery, executeRpc } from './query.js';
import { withActor } from './db.js';
import { assert } from './errors.js';
import { validateContactSubmission } from './validation/contactValidation.js';
import spiceHandler from './spice.js';

export function createApp({pools,env,mailer=null,store=null}){
  assert(env.SESSION_SECRET?.length>=40 && !env.SESSION_SECRET.includes('GENERATE'),'Configure SESSION_SECRET.');
  const origin=new URL(env.PUBLIC_SITE_URL).origin;
  const app=express();app.disable('x-powered-by');app.set('trust proxy','loopback');
  const buckets=new Map();
  const rate=(name,limit,windowMs)=>(req,res,next)=>{
    const now=Date.now(),key=name+':'+req.ip;
    let item=buckets.get(key);
    if(!item||now>=item.until){item={count:0,until:now+windowMs};buckets.set(key,item);}
    if(++item.count>limit){res.set('Retry-After',String(Math.ceil((item.until-now)/1000)));return res.status(429).json({error:'Muitas solicitações. Tente novamente em instantes.'});}
    if(buckets.size>5000){for(const [k,v] of buckets){if(v.until<=now)buckets.delete(k);}if(buckets.size>5000)buckets.delete(buckets.keys().next().value);}
    next();
  };
  app.use((req,res,next)=>{
    res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'});
    if(req.path.startsWith('/api/'))res.set('Cache-Control','no-store');
    if(!['GET','HEAD','OPTIONS'].includes(req.method)){
      const sent=req.get('Origin');
      assert(sent?sent===origin:req.get('X-Local-Request')==='1','Origem não autorizada.',403);
      assert(req.get('Sec-Fetch-Site')!=='cross-site','Origem não autorizada.',403);
    }
    next();
  });
  app.use('/api',rate('api',600,60000));
  app.get('/api/health',async(req,res)=>{await pools.auth.query('SELECT 1');res.json({ok:true});});
  app.use('/api',session({
    name:'localserver.sid',secret:env.SESSION_SECRET,resave:false,saveUninitialized:false,
    store:store||new (connectPgSimple(session))({pool:pools.auth,schemaName:'local_auth',tableName:'sessions',createTableIfMissing:false}),
    cookie:{httpOnly:true,sameSite:'lax',secure:env.COOKIE_SECURE==='true',maxAge:7*86400000,path:'/'},
  }));
  app.use(express.json({limit:'6mb'}));
  installAuth(app,{pools,env,mailer,rate});
  app.post('/api/query',async(req,res)=>res.json(await withActor(pools.api,req.user,conn=>executeQuery(conn,req.body))));
  app.post('/api/rpc',rate('rpc',120,60000),async(req,res)=>res.json(await withActor(pools.api,req.user,conn=>executeRpc(conn,req.body?.name,req.body?.params,req.user))));
  app.post('/api/contact',rate('contact',5,600000),async(req,res)=>{
    const v=validateContactSubmission(req.body);assert(v.ok,v.error||'Mensagem inválida.');
    if(!v.spam)await pools.auth.query('INSERT INTO public.contacts(name,email,message) VALUES($1,$2,$3)',[v.submission.name,v.submission.email,v.submission.message]);
    res.status(201).json({ok:true});
  });
  let simulating=false;
  app.post('/api/spice',rate('spice',6,60000),async(req,res)=>{
    assert(!simulating,'Há uma simulação em andamento. Tente novamente.',429);
    simulating=true;try{await spiceHandler(req,res);}finally{simulating=false;}
  });
  installStorage(app,{pools,env,rate});
  app.use('/api',(req,res)=>res.status(404).json({error:'Rota não encontrada.'}));
  app.use((error,req,res,next)=>{
    if(res.headersSent)return next(error);
    const code=error.code||error.type;
    const known={'42501':[403,'Operação não permitida.'],'23505':[409,'Registro já existe.'],'23503':[409,'Registro relacionado inexistente ou em uso.'],'23514':[400,'Dados fora dos limites permitidos.'],'22P02':[400,'Formato de dados inválido.'],'22023':[400,'Parâmetros inválidos.'],'entity.too.large':[413,'Solicitação muito grande.'],'entity.parse.failed':[400,'JSON inválido.']};
    const mapped=known[code];
    const status=error.status||mapped?.[0]||500;
    if(status>=500)console.error('Request failed:',code||error.name);
    res.status(status).json({error:error.status?error.message:status>=500?'Não foi possível concluir a solicitação.':mapped?.[1]||'Solicitação inválida.',code});
  });
  return app;
}
