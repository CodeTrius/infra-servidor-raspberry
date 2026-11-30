import {chromium} from 'playwright-core';
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const browser=await chromium.launch({headless:true,channel:'msedge'});
const page=await browser.newPage();
const errors=[],remote=[],failed=[];
page.on('pageerror',e=>errors.push(e.message));
page.on('request',r=>{if(new URL(r.url()).hostname.endsWith('.supabase.co'))remote.push(r.url());});
page.on('response',r=>{if(r.url().includes('/api/')&&r.status()>=400)failed.push({url:r.url(),status:r.status()});});
try{
 await page.goto('http://127.0.0.1:4173/login',{waitUntil:'networkidle'});
 await mkdir('test-results',{recursive:true});
 await page.screenshot({path:'test-results/login.png',fullPage:true});
 await page.locator('#auth-identifier').fill('demo');
 await page.locator('#auth-password').fill('local-demo-123');
 await page.getByRole('button',{name:'Sign in',exact:true}).click();
 await page.waitForURL('**/admin');
 await page.waitForLoadState('networkidle');
 await page.waitForTimeout(500);
 assert.ok(await page.getByText('Admin dashboard',{exact:true}).count());
 await page.screenshot({path:'test-results/admin.png',fullPage:true});
 const authenticated=await page.evaluate(async()=>{const r=await fetch('/api/auth/session');return r.json();});
 assert.equal(authenticated.session.user.email,'demo@local.test');
 await page.reload({waitUntil:'networkidle'});
 assert.ok(page.url().includes('/admin'));
 for(const route of ['/admin/content','/admin/projects','/admin/stats','/admin/tools','/content','/content/post/1','/profile']){
   await page.goto('http://127.0.0.1:4173'+route,{waitUntil:'networkidle'});
   await page.waitForTimeout(300);
   assert.ok((await page.locator('body').innerText()).length>100,'Página vazia: '+route);
 }
 assert.deepEqual(errors,[]);assert.deepEqual(remote,[]);assert.deepEqual(failed,[]);
 console.log(JSON.stringify({login:true,pages:8,sessionReload:true,errors,remote,failed}));
 await writeFile('test-results/browser.json',JSON.stringify({login:true,sessionReload:true,javascriptErrors:errors,supabaseRequests:remote,failedApiRequests:failed},null,2));
}finally{console.log(JSON.stringify({url:page.url(),errors,remote,failed}));await browser.close();}
