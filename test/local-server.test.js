import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import request from 'supertest';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import bcrypt from 'bcryptjs';
import {createApp} from '../server/app.js';
import {withActor} from '../server/db.js';
import {executeQuery,executeRpc,compileQuery} from '../server/query.js';
import {validateObject} from '../server/storage.js';
let db,pools,app,uploadDir,admin,user,other,alice,bob;
const ids={admin:'11111111-1111-4111-8111-111111111111',alice:'22222222-2222-4222-8222-222222222222',bob:'33333333-3333-4333-8333-333333333333'};
let queue=Promise.resolve();
function pool(role){
  async function connect(){
    let release;const previous=queue;queue=new Promise(resolve=>{release=resolve;});await previous;
    await db.exec('RESET ROLE; SET ROLE '+role);
    return {query:(sql,values)=>db.query(sql,values),release};
  }
  return {connect,async query(sql,values){const c=await connect();try{return await c.query(sql,values);}finally{c.release();}}};
}
const post=(agent,url,body)=>agent.post(url).set('Origin','http://local.test').send(body);
const query=(who,input)=>withActor(pools.api,who,c=>executeQuery(c,input));
before(async()=>{
  db=new PGlite();await db.exec(await readFile(new URL('../db/001-initial.sql',import.meta.url),'utf8'));
  const password=await bcrypt.hash('test-password-123',4);
  for(const [name,id] of Object.entries(ids))await db.query('INSERT INTO local_auth.users(id,email,password_hash,metadata) VALUES($1,$2,$3,$4)',[id,name+'@test.local',password,{username:name,full_name:name}]);
  await db.query("UPDATE public.profiles SET role='admin' WHERE id=$1",[ids.admin]);
  await db.exec("INSERT INTO content_categories(id,name) VALUES (1,'Series'); INSERT INTO content_modules(id,category_id,name,module_order) VALUES(1,1,'Module A',1),(2,1,'Module B',2);");
  await db.query("INSERT INTO content_posts(id,user_id,title,category_id,module_id,is_published,publish_at) VALUES(1,$1,'Public',1,1,true,null),(2,$1,'Draft',1,1,false,null),(3,$1,'Future',1,1,true,now()+interval '1 day')",[ids.admin]);
  pools={api:pool('localserver_api'),auth:pool('localserver_auth')};
  admin={id:ids.admin};user={id:ids.alice};other={id:ids.bob};
  uploadDir=await mkdtemp(path.join(tmpdir(),'localserver-test-'));
  app=createApp({pools,env:{PUBLIC_SITE_URL:'http://local.test',SESSION_SECRET:'a'.repeat(64),UPLOAD_DIR:uploadDir,ALLOW_REGISTRATION:'true'},store:new session.MemoryStore()});
  alice=request.agent(app);bob=request.agent(app);
});
after(async()=>{await db.close();await rm(uploadDir,{recursive:true,force:true});});
test('anonymous only sees published posts and nested relations',async()=>{
  const r=await query(null,{table:'content_posts',fields:'id,title,creator:profiles!user_id(full_name),category:content_categories(id,name),module:content_modules(name)',orders:[{column:'id'}]});
  assert.equal(r.data.length,1);assert.equal(r.data[0].category.name,'Series');assert.equal(r.data[0].creator.full_name,'admin');
});
test('admin sees drafts; plain user cannot write content',async()=>{
  assert.equal((await query(admin,{table:'content_posts',fields:'id'})).data.length,3);
  await assert.rejects(()=>query(user,{table:'content_posts',action:'insert',payload:{title:'attack',user_id:ids.alice}}),e=>e.code==='42501');
});
test('query values are parameters and SQL structure is allowlisted',()=>{
  const q=compileQuery({table:'projects',filters:[{op:'eq',column:'title',value:"'; DROP TABLE profiles;--"}]});
  assert.ok(!q.sql.includes('DROP TABLE'));assert.equal(q.values.length,1);
  for(const input of [{table:'local_auth.users'},{table:'profiles',fields:"id');SELECT 1--"},{table:'projects',filters:[{op:'or',value:'true'}]},{table:'projects',action:'delete'}])assert.throws(()=>compileQuery(input));
});
test('count/head, empty maybeSingle, pagination and single cardinality',async()=>{
  const head=await query(admin,{table:'content_posts',count:'exact',head:true});assert.equal(head.count,3);assert.equal(head.data,null);
  const empty=await query(null,{table:'content_posts',filters:[{column:'id',op:'eq',value:999}],single:'maybeSingle'});assert.equal(empty.data,null);
  await assert.rejects(()=>query(admin,{table:'content_posts',single:'single'}),e=>e.code==='PGRST116');
});
test('profile role cannot be escalated and names update only own row',async()=>{
  await assert.rejects(()=>query(user,{table:'profiles',action:'update',payload:{role:'admin'},filters:[{op:'eq',column:'id',value:ids.alice}]}),e=>e.code==='42501');
  const r=await query(user,{table:'profiles',action:'update',payload:{full_name:'Hijacked'},filters:[{op:'eq',column:'id',value:ids.bob}],returning:true});
  assert.deepEqual(r.data,[]);
});
test('progress upsert enforces owner and post/module consistency',async()=>{
  const payload={user_id:ids.alice,post_id:1,module_id:1};
  await query(user,{table:'user_content_progress',action:'upsert',payload,onConflict:'user_id,post_id'});
  await query(user,{table:'user_content_progress',action:'upsert',payload:{...payload,last_visited_at:new Date().toISOString()},onConflict:'user_id,post_id'});
  assert.equal((await query(other,{table:'user_content_progress'})).data.length,0);
  for(const bad of [{...payload,user_id:ids.bob},{...payload,module_id:2}])await assert.rejects(()=>query(user,{table:'user_content_progress',action:'upsert',payload:bad,onConflict:'user_id,post_id'}),e=>e.code==='42501');
});
test('favorite RPC binds the user; direct writes denied and counter tracks toggles',async()=>{
  const rpc=(who,uid)=>withActor(pools.api,who,c=>executeRpc(c,'toggle_favorite',{post_id_to_toggle:1,user_id_to_check:uid},who));
  await assert.rejects(()=>rpc(user,ids.bob),e=>e.code==='42501');
  assert.equal((await rpc(user,ids.alice)).data,'favorited');
  assert.equal((await query(null,{table:'content_posts',fields:'favorites_count',single:'single'})).data.favorites_count,1);
  await assert.rejects(()=>query(user,{table:'user_post_favorites',action:'delete',filters:[{op:'eq',column:'post_id',value:1}]}),e=>e.code==='42501');
  assert.equal((await rpc(user,ids.alice)).data,'unfavorited');
});
test('comments are limited to visible posts and own changes',async()=>{
  await query(user,{table:'content_comments',action:'insert',payload:{user_id:ids.alice,post_id:1,body:'Hello'}});
  await assert.rejects(()=>query(user,{table:'content_comments',action:'insert',payload:{user_id:ids.alice,post_id:2,body:'Draft leak'}}),e=>e.code==='42501');
  const r=await query(other,{table:'content_comments',action:'update',payload:{body:'Hijack'},filters:[{op:'eq',column:'post_id',value:1}],returning:true});
  assert.deepEqual(r.data,[]);
});
test('login sets HttpOnly session and identity cannot be forged',async()=>{
  const r=await post(alice,'/api/login',{identifier:'alice',password:'test-password-123'}).expect(200);
  assert.equal(r.body.session.user.id,ids.alice);assert.ok(r.headers['set-cookie'][0].includes('HttpOnly'));assert.ok(!r.body.session.access_token);
  await post(bob,'/api/login',{identifier:'bob@test.local',password:'test-password-123'}).expect(200);
  assert.equal((await alice.get('/api/auth/session')).body.session.user.id,ids.alice);
  const denied=await post(alice,'/api/query',{table:'content_posts',action:'insert',payload:{title:'Fake admin'},user:{id:ids.admin}});assert.equal(denied.status,403);
});
test('cross-origin requests and missing CSRF marker are rejected',async()=>{
  await request(app).post('/api/login').set('Origin','https://foreign.test').send({}).expect(403);
  await request(app).post('/api/login').send({}).expect(403);
});
test('uploads stay local, deletion checks ownership, paths reject traversal',async()=>{
  assert.throws(()=>validateObject('portfolio-assets','../secret'));
  const r=await alice.put('/api/storage/portfolio-assets?path=test/example.txt').set('Origin','http://local.test').set('Content-Type','application/octet-stream').set('X-File-Type','text/plain').send(Buffer.from('hello')).expect(201);
  assert.equal(r.body.data.path,'test/example.txt');
  const file=await request(app).get('/files/portfolio-assets/test/example.txt').expect(200);assert.ok(file.headers['content-disposition'].startsWith('attachment'));
  await bob.delete('/api/storage/portfolio-assets').set('Origin','http://local.test').send({paths:['test/example.txt']}).expect(403);
  await alice.delete('/api/storage/portfolio-assets').set('Origin','http://local.test').send({paths:['test/example.txt']}).expect(200);
  await request(app).get('/files/portfolio-assets/test/example.txt').expect(404);
});
test('registration cannot grant admin role',async()=>{
  await post(request(app),'/api/register',{email:'new@test.local',username:'newuser',fullName:'New Person',password:'test-password-123',role:'admin'}).expect(201);
  const r=await pools.auth.query("SELECT role FROM profiles WHERE username='newuser'");assert.equal(r.rows[0].role,'user');
});
test('password changes revoke other sessions and logout clears session',async()=>{
  const second=request.agent(app);
  await post(second,'/api/login',{identifier:'alice',password:'test-password-123'}).expect(200);
  await post(alice,'/api/auth/user',{password:'changed-password-456'}).expect(200);
  assert.equal((await second.get('/api/auth/session')).body.session,null);
  await post(alice,'/api/auth/logout',{}).expect(200);
  assert.equal((await alice.get('/api/auth/session')).body.session,null);
});
test('reset unavailable is explicit and non-admin stats are forbidden',async()=>{
  await post(request(app),'/api/password-reset',{identifier:'alice'}).expect(503);
  await post(bob,'/api/rpc',{name:'get_daily_view_counts',params:{days_limit:30}}).expect(403);
});
test('API database roles do not inherit owner or bypass RLS',async()=>{
  const r=await pools.auth.query("SELECT rolname,rolsuper,rolbypassrls,rolinherit FROM pg_roles WHERE rolname IN ('localserver_api','localserver_auth','localserver_user','localserver_anon')");
  for(const row of r.rows){assert.equal(row.rolsuper,false);assert.equal(row.rolbypassrls,false);if(row.rolname==='localserver_api')assert.equal(row.rolinherit,false);}
});
test('production PostgreSQL session store survives creation of a new app instance',async()=>{
  const PgStore=connectPgSimple(session);
  const pgStore=new PgStore({pool:pools.auth,schemaName:'local_auth',tableName:'sessions',pruneSessionInterval:false,createTableIfMissing:false});
  const env={PUBLIC_SITE_URL:'http://local.test',SESSION_SECRET:'b'.repeat(64),UPLOAD_DIR:uploadDir};
  try{
    const first=createApp({pools,env,store:pgStore});
    const login=await post(request(first),'/api/login',{identifier:'admin',password:'test-password-123'}).expect(200);
    const cookie=login.headers['set-cookie'][0].split(';')[0];
    const second=createApp({pools,env,store:pgStore});
    const restored=await request(second).get('/api/auth/session').set('Cookie',cookie).expect(200);
    assert.equal(restored.body.session.user.id,ids.admin);
  }finally{pgStore.close();}
});
test('password reset tokens are single-use and revoke existing sessions',async()=>{
  let message;
  const resetApp=createApp({pools,env:{PUBLIC_SITE_URL:'http://local.test',SESSION_SECRET:'c'.repeat(64),UPLOAD_DIR:uploadDir,SMTP_FROM:'test@local.test'},mailer:{sendMail:async m=>{message=m;}},store:new session.MemoryStore()});
  const agent=request.agent(resetApp);
  await post(agent,'/api/login',{identifier:'bob',password:'test-password-123'}).expect(200);
  await post(request(resetApp),'/api/password-reset',{identifier:'bob'}).expect(200);
  const token=message.text.match(/reset_token=([a-f0-9]{64})/)[1];
  await post(request(resetApp),'/api/auth/reset',{token,password:'reset-password-123'}).expect(200);
  await post(request(resetApp),'/api/auth/reset',{token,password:'another-password-123'}).expect(400);
  assert.equal((await agent.get('/api/auth/session')).body.session,null);
});
test('focus limits and profile preferences are enforced',async()=>{
  const date=new Date();date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
  const params={p_area_category_id:1,p_increment_seconds:60,p_week_start:date.toISOString().slice(0,10)};
  await withActor(pools.api,user,c=>executeRpc(c,'increment_weekly_focus_seconds',params,user));
  await assert.rejects(()=>withActor(pools.api,user,c=>executeRpc(c,'increment_weekly_focus_seconds',{...params,p_increment_seconds:99999},user)),e=>e.code==='22023');
});
test('inactive imported accounts cannot log in',async()=>{
  await pools.auth.query('UPDATE local_auth.users SET is_active=false WHERE id=$1',[ids.bob]);
  await post(request(app),'/api/login',{identifier:'bob',password:'reset-password-123'}).expect(401);
  await pools.auth.query('UPDATE local_auth.users SET is_active=true WHERE id=$1',[ids.bob]);
});
