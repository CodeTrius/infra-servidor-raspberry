import pg from 'pg';
import bcrypt from 'bcryptjs';
import {stdin,stdout} from 'node:process';
import {validatePassword} from '../server/auth.js';
const [action,emailArg,usernameArg]=process.argv.slice(2);
if(!['create-admin','reset-password'].includes(action)||!emailArg)throw new Error('Uso: sudo -u postgres node scripts/manage-user.mjs create-admin EMAIL USUARIO | reset-password EMAIL');
async function hiddenPassword(prompt){
 if(!stdin.isTTY)throw new Error('Execute em terminal interativo para ocultar a senha.');
 stdout.write(prompt);stdin.setEncoding('utf8');stdin.setRawMode(true);stdin.resume();
 return new Promise((resolve,reject)=>{
  let value='';
  const done=()=>{stdin.off('data',onData);stdin.setRawMode(false);stdin.pause();stdout.write('\n');};
  function onData(chunk){
   for(const c of chunk.toString('utf8')){
    if(c==='\u0003'){done();reject(new Error('Cancelado.'));return;}
    if(c==='\r'||c==='\n'){done();resolve(value);return;}
    if(c==='\u007f'||c==='\b')value=value.slice(0,-1);
    else if(c>=' ')value+=c;
   }
  }
  stdin.on('data',onData);
 });
}
const password=await hiddenPassword('Nova senha: ');validatePassword(password);
if(password!==await hiddenPassword('Confirme a senha: '))throw new Error('As senhas não coincidem.');
const email=emailArg.trim().toLowerCase();
if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('E-mail inválido.');
const conn=new pg.Client({connectionString:process.env.ADMIN_DATABASE_URL||'postgresql:///localserver?host=/var/run/postgresql'});
try{
 await conn.connect();await conn.query('BEGIN');
 const hash=await bcrypt.hash(password,10);
 if(action==='create-admin'){
  if(!/^[a-z0-9_]{3,30}$/.test(usernameArg||''))throw new Error('Nome de usuário inválido.');
  const r=await conn.query('INSERT INTO local_auth.users(email,password_hash,metadata) VALUES($1,$2,$3) RETURNING id',[email,hash,{username:usernameArg,full_name:usernameArg}]);
  await conn.query("UPDATE public.profiles SET role='admin' WHERE id=$1",[r.rows[0].id]);
 }else{
  const r=await conn.query('UPDATE local_auth.users SET password_hash=$2,session_version=session_version+1 WHERE lower(email)=$1 RETURNING id',[email,hash]);
  if(!r.rowCount)throw new Error('Conta não encontrada.');
  await conn.query('DELETE FROM local_auth.reset_tokens WHERE user_id=$1',[r.rows[0].id]);
 }
 await conn.query('COMMIT');console.log('Conta atualizada.');
}catch(e){await conn.query('ROLLBACK');console.error(e.code||e.message);process.exitCode=1;}finally{await conn.end();}
