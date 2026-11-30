// Development preview with synthetic data, never connected to Supabase.
import {PGlite} from '@electric-sql/pglite';
import express from 'express';
import session from 'express-session';
import bcrypt from 'bcryptjs';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createApp} from '../server/app.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const db=new PGlite();
await db.exec(await readFile(path.join(root,'db/001-initial.sql'),'utf8'));
const id='11111111-1111-4111-8111-111111111111';
await db.query('INSERT INTO local_auth.users(id,email,password_hash,metadata) VALUES($1,$2,$3,$4)',[id,'demo@local.test',await bcrypt.hash('local-demo-123',4),{username:'demo',full_name:'Demonstração'}]);
await db.query("UPDATE profiles SET role='admin' WHERE id=$1",[id]);
await db.exec("INSERT INTO content_categories(id,name) VALUES(1,'Eletrônica'); INSERT INTO content_modules(id,category_id,name,module_order) VALUES(1,1,'Introdução',1);");
await db.query("INSERT INTO content_posts(id,user_id,title,content,is_published,category_id,module_id) VALUES(1,$1,'Servidor local funcionando','<p>Conteúdo de teste servido pela API local e PostgreSQL.</p>',true,1,1)",[id]);
let queue=Promise.resolve();
function pool(role){
 async function connect(){let release;const previous=queue;queue=new Promise(resolve=>{release=resolve;});await previous;await db.exec('RESET ROLE; SET ROLE '+role);return {query:(q,p)=>db.query(q,p),release};}
 return {connect,async query(q,p){const c=await connect();try{return await c.query(q,p);}finally{c.release();}}};
}
const uploads=await mkdtemp(path.join(tmpdir(),'localserver-preview-'));
const app=createApp({pools:{api:pool('localserver_api'),auth:pool('localserver_auth')},env:{PUBLIC_SITE_URL:'http://127.0.0.1:4173',SESSION_SECRET:'preview-only-secret-not-for-production-1234567890',UPLOAD_DIR:uploads,ALLOW_REGISTRATION:'true'},store:new session.MemoryStore()});
app.use(express.static(path.join(root,'website-raspberry/dist')));
app.get('/{*path}',(req,res)=>res.sendFile(path.join(root,'website-raspberry/dist/index.html')));
const server=app.listen(4173,'127.0.0.1',()=>console.log('Preview: http://127.0.0.1:4173 — demo / local-demo-123'));
async function stop(){server.close(async()=>{await db.close();await rm(uploads,{recursive:true,force:true});process.exit(0);});}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
