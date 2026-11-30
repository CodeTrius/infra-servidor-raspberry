import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {importSnapshot,assignUsernames,rewriteValue} from '../scripts/import-lib.mjs';
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const fileId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const inventory=JSON.parse(await readFile(new URL('../db/source-inventory.json',import.meta.url),'utf8'));
function snapshot(){
  const tables=Object.fromEntries([...new Set(inventory.columns.map(c=>c.table_name))].map(t=>[t,[]]));
  tables.profiles=[{id,role:'admin',full_name:'Alice Original'}];
  // Child deliberately precedes parent to verify deferred FK validation.
  tables.content_categories=[{id:20,name:'Child',parent_id:10},{id:10,name:'Parent',parent_id:null}];
  tables.content_posts=[{id:25,user_id:id,title:'Lesson',is_published:true,category_id:20,part_number:7,content:'<img src="https://project.supabase.co/storage/v1/object/public/content-images/test.png">'}];
  return {format:1,sourceOrigin:'https://project.supabase.co',tables,users:[{id,email:'ALICE@test.local',metadata:{},password_hash:null,created_at:new Date().toISOString(),email_confirmed_at:new Date().toISOString()}],files:[]};
}
test('migration preserves IDs, roles, rewrites files, advances sequences and refuses nonempty DB',async()=>{
  const db=new PGlite();const dir=await mkdtemp(path.join(tmpdir(),'localserver-import-'));
  try{
    await db.exec(await readFile(new URL('../db/001-initial.sql',import.meta.url),'utf8'));
    const data=snapshot(),bytes=Buffer.from('image bytes');
    data.files.push({bucket:'content-images',path:'test.png',disk_name:fileId,owner_id:id,mime:'image/png',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
    await mkdir(path.join(dir,'files'));await writeFile(path.join(dir,'files',fileId),bytes);await writeFile(path.join(dir,'snapshot.json'),JSON.stringify(data));
    const result=await importSnapshot(db,dir,path.join(dir,'uploads'));assert.equal(result.users,1);assert.equal(result.files,1);
    const profile=(await db.query('SELECT * FROM profiles')).rows[0];assert.equal(profile.id,id);assert.equal(profile.role,'admin');assert.equal(profile.username,'alice_original');
    const post=(await db.query('SELECT * FROM content_posts')).rows[0];assert.equal(post.content,'<img src="/files/content-images/test.png">');
    assert.equal((await db.query("INSERT INTO content_posts(title,user_id) VALUES('next',$1) RETURNING id,part_number",[id])).rows[0].id,26);
    await assert.rejects(()=>importSnapshot(db,dir,path.join(dir,'uploads')),/banco local vazio/);
  }finally{await db.close();await rm(dir,{recursive:true,force:true});}
});
test('migration is rolled back when exported files are corrupt',async()=>{
  const db=new PGlite();const dir=await mkdtemp(path.join(tmpdir(),'localserver-corrupt-'));
  try{
    await db.exec(await readFile(new URL('../db/001-initial.sql',import.meta.url),'utf8'));
    const data=snapshot();data.files=[{bucket:'content-images',path:'test.png',disk_name:fileId,owner_id:id,mime:'image/png',size:5,sha256:'wrong'}];
    await mkdir(path.join(dir,'files'));await writeFile(path.join(dir,'files',fileId),'wrong');await writeFile(path.join(dir,'snapshot.json'),JSON.stringify(data));
    await assert.rejects(()=>importSnapshot(db,dir,path.join(dir,'uploads')),/corrompido/);
    assert.equal((await db.query('SELECT count(*) FROM local_auth.users')).rows[0].count,0);
    assert.equal((await db.query('SELECT count(*) FROM public.content_posts')).rows[0].count,0);
  }finally{await db.close();await rm(dir,{recursive:true,force:true});}
});
test('usernames are unique and object/HTML references are rewritten recursively',()=>{
  const data=snapshot();data.users.push({...data.users[0],id:'another'});
  data.tables.profiles.push({id:'another',full_name:'Alice Original'});
  const users=assignUsernames(data);assert.notEqual(users[0].metadata.username,users[1].metadata.username);
  assert.deepEqual(rewriteValue({quiz:['https://project.supabase.co/storage/v1/object/public/files/a.pdf']},data.sourceOrigin),{quiz:['/files/files/a.pdf']});
  data.tables.profiles[0].username='a'.repeat(30);
  assert.equal(assignUsernames(data)[0].metadata.username,'a'.repeat(30));
});
