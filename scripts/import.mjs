import 'dotenv/config';
import pg from 'pg';
import path from 'node:path';
import {importSnapshot} from './import-lib.mjs';
if(!process.argv[2])throw new Error('Informe a pasta exportada: node scripts/import.mjs /caminho/exportacao');
const conn=new pg.Client({connectionString:process.env.ADMIN_DATABASE_URL||'postgresql:///localserver?host=/var/run/postgresql'});
try{
 await conn.connect();
 const result=await importSnapshot(conn,path.resolve(process.argv[2]),process.env.UPLOAD_DIR||'/var/lib/localserver/uploads');
 console.log('Importação concluída:',result);
}catch(e){console.error('Importação cancelada:',e.code||e.message);process.exitCode=1;}finally{await conn.end();}
