import {spawn} from 'node:child_process';
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function run(command,args,cwd){return new Promise((resolve,reject)=>{const p=spawn(command,args,{cwd,stdio:'inherit',shell:false});p.on('error',reject);p.on('exit',code=>code===0?resolve():reject(new Error(command+' failed: '+code)));});}
const site=path.join(root,'website-raspberry');
await run(process.execPath,['scripts/prepare-public-assets.mjs'],site);
await run(process.execPath,['node_modules/vite/bin/vite.js','build'],site);
const timestamp=new Date().toISOString().replace(/[:.]/g,'-');
const release=path.join(root,'release','archilyra-'+timestamp);
await mkdir(release,{recursive:true});
for(const name of ['server','db','scripts','deploy'])await cp(path.join(root,name),path.join(release,name),{recursive:true,filter:source=>!source.endsWith('copy-website.mjs')&&!source.endsWith('prepare-local.mjs')});
await cp(path.join(site,'dist'),path.join(release,'site'),{recursive:true});
for(const name of ['package.json','package-lock.json','.env.example','README.md','GUIA-RASPBERRY.md'])await cp(path.join(root,name),path.join(release,name));
await writeFile(path.join(root,'release','LATEST.txt'),release+'\n');
console.log('Pacote pronto: '+release);
