// Run on the PC. Requires a privileged, read-only source connection.
import 'dotenv/config';
import pg from 'pg';
import {mkdir,writeFile} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {Transform,Readable} from 'node:stream';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
const inventory=JSON.parse(await readFile(new URL('../db/source-inventory.json',import.meta.url),'utf8'));
const tables=[...new Set(inventory.columns.map(c=>c.table_name))];
const env=process.env;
if(!env.SOURCE_DATABASE_URL||!env.SOURCE_STORAGE_URL)throw new Error('Configure SOURCE_DATABASE_URL e SOURCE_STORAGE_URL em .env.export. Não use a chave anon.');
const storage=new URL(env.SOURCE_STORAGE_URL);
if(storage.protocol!=='https:')throw new Error('SOURCE_STORAGE_URL exige HTTPS.');
const destination=path.resolve(process.argv[2]||('export/'+new Date().toISOString().replace(/[:.]/g,'-')));
await mkdir(destination,{recursive:true,mode:0o700});await mkdir(path.join(destination,'files'),{mode:0o700});
// Preserve dates and timestamps without converting them through the PC timezone.
for(const type of [1082,1114,1184])pg.types.setTypeParser(type,value=>value);
const connection=new URL(env.SOURCE_DATABASE_URL);
for(const key of ['sslmode','ssl','sslcert','sslkey','sslrootcert'])connection.searchParams.delete(key);
const source=new pg.Client({connectionString:connection.toString(),connectionTimeoutMillis:15000,
 ssl:{rejectUnauthorized:true,...(env.SOURCE_CA_FILE?{ca:await readFile(env.SOURCE_CA_FILE,'utf8')}:{})}});
const snapshot={format:1,createdAt:new Date().toISOString(),sourceOrigin:storage.origin,tables:{},users:[],files:[]};
try{
 await source.connect();await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const live=(await source.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position")).rows;
 const expected=new Set(inventory.columns.map(c=>c.table_name+'.'+c.name));
 const actual=new Set(live.map(c=>c.table_name+'.'+c.column_name));
 const unexpected=[...actual].filter(key=>!expected.has(key)&&key!=='profiles.username');
 const missing=[...expected].filter(key=>!actual.has(key));
 if(unexpected.length||missing.length)throw new Error('O esquema de origem mudou desde o inventário. Atualize a adaptação antes de exportar; nenhum dado foi importado.');
 for(const table of tables){
  snapshot.tables[table]=(await source.query('SELECT * FROM public."'+table+'"')).rows;
  console.log(table+': '+snapshot.tables[table].length+' registros');
 }
 snapshot.users=(await source.query('SELECT id,email,encrypted_password AS password_hash,raw_user_meta_data AS metadata,created_at,email_confirmed_at,banned_until,deleted_at FROM auth.users ORDER BY id')).rows;
 const objects=(await source.query("SELECT bucket_id,name,owner_id,metadata FROM storage.objects WHERE bucket_id IN ('files','article-files','portfolio-assets','content-images') ORDER BY bucket_id,name")).rows;
 await source.query('COMMIT');
 for(const object of objects){
  const id=randomUUID();
  const url=new URL('/storage/v1/object/public/'+encodeURIComponent(object.bucket_id)+'/'+object.name.split('/').map(encodeURIComponent).join('/'),storage);
  const response=await fetch(url,{redirect:'error'});
  if(!response.ok)throw new Error('Falha ao exportar um arquivo ('+response.status+'). Exportação não concluída.');
  let size=0;const hash=createHash('sha256');
  const counter=new Transform({transform(chunk,encoding,callback){size+=chunk.length;hash.update(chunk);callback(null,chunk);}});
  await pipeline(Readable.fromWeb(response.body),counter,createWriteStream(path.join(destination,'files',id),{flags:'wx',mode:0o600}));
  snapshot.files.push({bucket:object.bucket_id,path:object.name,disk_name:id,owner_id:object.owner_id||null,mime:response.headers.get('content-type')?.split(';')[0]||'application/octet-stream',size,sha256:hash.digest('hex')});
 }
 await writeFile(path.join(destination,'snapshot.json'),JSON.stringify(snapshot),{flag:'wx',mode:0o600});
 console.log('Exportação concluída: '+destination+'; '+snapshot.files.length+' arquivos. O snapshot contém dados pessoais e hashes de senha.');
}catch(error){console.error('Exportação interrompida:',error.code||error.message);process.exitCode=1;}
finally{await source.end();}
