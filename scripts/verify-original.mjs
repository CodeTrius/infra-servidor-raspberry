import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const manifest=JSON.parse(await readFile(new URL('../copy-verification.json',import.meta.url),'utf8'));
const changed=[];
for(const file of manifest.files){
  try{
    const bytes=await readFile(path.join(manifest.source,file.path));
    if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)changed.push(file.path);
  }catch{changed.push(file.path);}
}
console.log(manifest.files.length+' arquivos do original conferidos. Diferenças desde a cópia: '+changed.length);
if(changed.length){console.log(changed.join('\n'));process.exitCode=1;}
