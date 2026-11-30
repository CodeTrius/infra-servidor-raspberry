import { randomUUID } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { assert, HttpError } from './errors.js';
import { withActor } from './db.js';

const buckets=new Set(['files','article-files','portfolio-assets','content-images']);
export function validateObject(bucket,key){
  assert(buckets.has(bucket),'Pasta de arquivos inválida.');
  assert(typeof key==='string'&&key.length>0&&key.length<=500&&!key.includes('\\')&&!/[\x00-\x1f]/.test(key)&&key.split('/').every(p=>p&&p!=='.'&&p!=='..'),'Caminho inválido.');
}
const inlineTypes=new Set(['image/png','image/jpeg','image/gif','image/webp','image/avif','video/mp4','video/webm','audio/mpeg','audio/ogg']);
export function installStorage(app,{pools,env,rate}){
  const root=path.resolve(env.UPLOAD_DIR);
  app.put('/api/storage/:bucket',rate('upload',15,60000),async(req,res)=>{
    assert(req.user,'Entre na sua conta.',401);
    const bucket=req.params.bucket,key=req.query.path;validateObject(bucket,key);
    await withActor(pools.api,req.user,async conn=>{
      if(bucket!=='portfolio-assets')assert((await conn.query('SELECT public.is_admin() AS ok')).rows[0].ok,'Acesso restrito.',403);
    });
    assert(req.is('application/octet-stream'),'Envie o arquivo como application/octet-stream.');
    await mkdir(root,{recursive:true});
    const id=randomUUID(), file=path.join(root,id),max=Number(env.MAX_UPLOAD_BYTES||209715200);
    let size=0;
    const counter=new Transform({transform(chunk,encoding,cb){size+=chunk.length;cb(size>max?new HttpError(413,'Arquivo maior que o limite permitido.'):null,chunk);}});
    try{
      await pipeline(req,counter,createWriteStream(file,{flags:'wx',mode:0o600}));
      assert(size>0,'Arquivo vazio.');
      const mime=String(req.get('X-File-Type')||'application/octet-stream').slice(0,100);
      await withActor(pools.api,req.user,conn=>conn.query('INSERT INTO local_auth.files(bucket,path,disk_name,owner_id,mime,size) VALUES($1,$2,$3,$4,$5,$6)',[bucket,key,id,req.user.id,mime,size]));
      res.status(201).json({data:{path:key},error:null});
    }catch(e){await unlink(file).catch(()=>{});throw e;}
  });
  app.delete('/api/storage/:bucket',async(req,res)=>{
    assert(req.user,'Entre na sua conta.',401);
    const paths=req.body?.paths;assert(Array.isArray(paths)&&paths.length>0&&paths.length<=100);
    paths.forEach(key=>validateObject(req.params.bucket,key));
    const deleted=await withActor(pools.api,req.user,async conn=>{
      const allowed=(await conn.query('SELECT path FROM local_auth.files WHERE bucket=$1 AND path=ANY($2) AND (owner_id=auth.uid() OR public.is_admin())',[req.params.bucket,paths])).rows;
      assert(new Set(allowed.map(x=>x.path)).size===new Set(paths).size,'Arquivo inexistente ou sem permissão.',403);
      return (await conn.query('DELETE FROM local_auth.files WHERE bucket=$1 AND path=ANY($2) RETURNING disk_name,path',[req.params.bucket,paths])).rows;
    });
    for(const row of deleted)await unlink(path.join(root,row.disk_name)).catch(()=>{});
    res.json({data:deleted.map(r=>({name:r.path})),error:null});
  });
  app.get('/files/:bucket/*key',async(req,res)=>{
    const key=req.params.key.join('/');validateObject(req.params.bucket,key);
    const row=await withActor(pools.api,null,async conn=>(await conn.query('SELECT disk_name,mime,path FROM local_auth.files WHERE bucket=$1 AND path=$2',[req.params.bucket,key])).rows[0]);
    assert(row,'Arquivo não encontrado.',404);
    res.set({'X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'",'Cache-Control':'public, max-age=3600'});
    if(inlineTypes.has(row.mime))res.type(row.mime);else{res.type('application/octet-stream');res.attachment(path.basename(row.path));}
    res.sendFile(path.join(root,row.disk_name),err=>{if(err&&!res.headersSent)res.status(404).end();});
  });
}
