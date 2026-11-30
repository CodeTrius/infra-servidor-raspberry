import bcrypt from 'bcryptjs';
import { randomBytes, createHash } from 'node:crypto';
import { assert } from './errors.js';
import { validateLoginPayload, validateRegisterPayload, validatePasswordResetPayload } from './validation/authValidation.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const dummyHash = bcrypt.hashSync('constant-dummy-password-for-timing', 10);
const save = req => new Promise((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
const regenerate = req => new Promise((resolve,reject)=>req.session.regenerate(e=>e?reject(e):resolve()));
const destroy = req => new Promise((resolve,reject)=>req.session.destroy(e=>e?reject(e):resolve()));
export function validatePassword(password) {
  assert(typeof password==='string' && password.length>=8 && Buffer.byteLength(password)<=72,'Use uma senha de pelo menos 8 caracteres e no máximo 72 bytes.');
}
export const publicSession = user => user ? {user:{id:user.id,email:user.email,user_metadata:user.metadata},token_type:'cookie'} : null;
export function installAuth(app,{pools,env,mailer,rate}) {
  app.use('/api',async(req,res,next)=>{
    if(req.session?.uid){
      const found=await pools.auth.query('SELECT id,email,metadata,session_version FROM local_auth.users WHERE id=$1 AND is_active AND (disabled_until IS NULL OR disabled_until<=now())',[req.session.uid]);
      const user=found.rows[0];
      if(user && user.session_version===req.session.version) req.user=user;
      else await destroy(req);
    }
    next();
  });
  app.get('/api/auth/session',(req,res)=>res.json({session:publicSession(req.user)}));
  app.get('/api/auth/config',(req,res)=>res.json({registration:env.ALLOW_REGISTRATION==='true',passwordReset:!!mailer,oauth:[]}));
  app.post('/api/login',rate('login',10,60000),async(req,res)=>{
    const v=validateLoginPayload(req.body); assert(v.ok,'Dados de acesso inválidos.',400);
    const result=await pools.auth.query(
      'SELECT u.* FROM local_auth.users u JOIN public.profiles p ON p.id=u.id WHERE lower(u.email)=lower($1) OR lower(p.username)=lower($1) LIMIT 1',
      [v.identifier]);
    const user=result.rows[0];
    const valid=await bcrypt.compare(v.password,user?.password_hash||dummyHash);
    assert(valid && user?.password_hash && user.is_active && (!user.disabled_until || new Date(user.disabled_until)<=new Date()),'Usuário ou senha inválidos.',401);
    await regenerate(req); req.session.uid=user.id;req.session.version=user.session_version;
    await save(req); res.json({session:publicSession(user)});
  });
  app.post('/api/auth/logout',async(req,res)=>{await destroy(req);res.clearCookie('localserver.sid',{path:'/'}).json({ok:true});});
  app.post('/api/register',rate('register',5,600000),async(req,res)=>{
    assert(env.ALLOW_REGISTRATION==='true','O cadastro está desativado nesta instalação.',403);
    const v=validateRegisterPayload(req.body);assert(v.ok,v.error||'Dados inválidos.');
    const {email,fullName,username,password}=v.submission;validatePassword(password);
    const hash=await bcrypt.hash(password,10);
    try{
      await pools.auth.query('INSERT INTO local_auth.users(email,password_hash,metadata) VALUES($1,$2,$3)',[email,hash,{full_name:fullName,username}]);
    }catch(e){if(e.code==='23505'){assert(false,'E-mail ou nome de usuário indisponível.',409);}throw e;}
    res.status(201).json({ok:true});
  });
  app.post('/api/auth/user',rate('profile',30,60000),async(req,res)=>{
    assert(req.user,'Entre na sua conta.',401);
    const body=req.body||{};assert(Object.keys(body).every(k=>['data','password','email'].includes(k)));
    assert(!body.email,'A troca de e-mail exige atualização pelo administrador.');
    if(body.password)validatePassword(body.password);
    let metadata={...req.user.metadata};
    if(body.data){
      assert(typeof body.data==='object' && !Array.isArray(body.data));
      for(const key of ['full_name','timezone','last_seen_at','avatar_url']){
        if(Object.hasOwn(body.data,key)){assert(typeof body.data[key]==='string'&&body.data[key].length<=500);metadata[key]=body.data[key];}
      }
      if(Object.hasOwn(body.data,'focus_goal_hours')){
        assert(Number.isFinite(body.data.focus_goal_hours)&&body.data.focus_goal_hours>=1&&body.data.focus_goal_hours<=168);
        metadata.focus_goal_hours=body.data.focus_goal_hours;
      }
    }
    const result=await pools.auth.query('UPDATE local_auth.users SET metadata=$2,password_hash=coalesce($3,password_hash),session_version=session_version+$4 WHERE id=$1 RETURNING id,email,metadata,session_version',
      [req.user.id,metadata,body.password?await bcrypt.hash(body.password,10):null,body.password?1:0]);
    req.session.version=result.rows[0].session_version;await save(req);
    res.json({session:publicSession(result.rows[0])});
  });
  app.post('/api/password-reset',rate('reset',5,600000),async(req,res)=>{
    assert(mailer,'A recuperação por e-mail ainda não foi configurada. Entre em contato com o administrador.',503);
    const v=validatePasswordResetPayload(req.body);assert(v.ok,'Informe e-mail ou nome de usuário.');
    const user=(await pools.auth.query('SELECT u.id,u.email FROM local_auth.users u JOIN public.profiles p ON p.id=u.id WHERE lower(u.email)=lower($1) OR lower(p.username)=lower($1) LIMIT 1',[v.identifier])).rows[0];
    if(user){
      const token=randomBytes(32).toString('hex');
      await pools.auth.query('DELETE FROM local_auth.reset_tokens WHERE user_id=$1 OR expires_at<now()',[user.id]);
      await pools.auth.query("INSERT INTO local_auth.reset_tokens(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '30 minutes')",[digest(token),user.id]);
      await mailer.sendMail({from:env.SMTP_FROM,to:user.email,subject:'Redefinir senha — ArchiLyra',
        text:'Abra este endereço em até 30 minutos para redefinir sua senha: '+env.PUBLIC_SITE_URL+'/update-password#reset_token='+token});
    }
    res.json({ok:true});
  });
  app.post('/api/auth/reset',rate('reset-confirm',10,60000),async(req,res)=>{
    const {token,password}=req.body||{};assert(typeof token==='string'&&/^[a-f0-9]{64}$/.test(token),'Link inválido.');
    validatePassword(password);
    const hash=await bcrypt.hash(password,10);
    const conn=await pools.auth.connect();
    try{
      await conn.query('BEGIN');
      const row=(await conn.query('DELETE FROM local_auth.reset_tokens WHERE token_hash=$1 AND expires_at>now() RETURNING user_id',[digest(token)])).rows[0];
      assert(row,'Link expirado ou já utilizado.',400);
      await conn.query('UPDATE local_auth.users SET password_hash=$2,session_version=session_version+1 WHERE id=$1',[row.user_id,hash]);
      await conn.query('DELETE FROM local_auth.reset_tokens WHERE user_id=$1',[row.user_id]);
      await conn.query('COMMIT');
    }catch(e){await conn.query('ROLLBACK');throw e;}finally{conn.release();}
    await destroy(req);res.json({ok:true});
  });
}
