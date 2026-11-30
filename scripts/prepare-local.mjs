import {readFile,writeFile} from 'node:fs/promises';
const fix=async(file,fn)=>writeFile(file,fn(await readFile(file,'utf8')));
await fix('db/001-initial.sql',s=>s.replace(/^\$function\$$/gm,'$function$;'));
await fix('website-raspberry/package.json',s=>{const p=JSON.parse(s);delete p.dependencies['@supabase/supabase-js'];delete p.devDependencies.supabase;p.dependencies['mathjax-full']='3.2.2';return JSON.stringify(p,null,2)+'\n';});
await fix('website-raspberry/src/pages/RegistrationSuccessPage.jsx',s=>s.replace("{t('auth.successText')}","{'Conta criada. Você já pode entrar com seu e-mail ou nome de usuário e senha.'}"));
await fix('website-raspberry/src/pages/RegisterPage.jsx',s=>s.replace("text: t(key)","text: payload?.error || t(key)"));
await fix('website-raspberry/src/features/auth/useLoginController.js',s=>s.replace('com service_role.','na API local.'));
