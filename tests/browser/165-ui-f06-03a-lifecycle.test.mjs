// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual CapabilityProvider, PluginPanel and SideDock / Chrome CDP; test-only lifecycle owner',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
let ws,seq=0,exit=2;
const pending=new Map();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){
 return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<60;i++){try{if(await ev(expr))return;}catch{}await delay(100);}throw Error('Precondition timed out: '+expr);}
async function click(sel){const ok=await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()');assert.equal(ok,true,'visible click target '+sel);}
async function reloadCatalog(){
 const origin=await ev('performance.timeOrigin');
 await send('Page.reload',{ignoreCache:true});
 await wait("performance.timeOrigin!=="+JSON.stringify(origin)+"&&document.readyState==='complete'&&document.querySelector('[data-lifecycle-ready]')?.dataset.lifecycleReady==='true'");
}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'lifecycle-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
const button='[data-plugin="review.lifecycle"]';
const tab='.ws-side-dock [role=tab][aria-label="Lifecycle"]';
const exists=sel=>"!!document.querySelector("+JSON.stringify(sel)+")";
const status=(s)=>"document.querySelector("+JSON.stringify(button)+")?.closest('.plugin-manager__card, .plugin-manager__detail-header')?.querySelector('.plugin-manager__status')?.textContent.includes("+JSON.stringify(s)+")";
const disabled=()=>ev("document.querySelector("+JSON.stringify(button)+").disabled");
const outcome=(s)=>"document.querySelector('#outcome')?.textContent==="+JSON.stringify(s);
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
 await send('Runtime.enable');await send('Page.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("document.querySelector('[data-lifecycle-ready]')?.dataset.lifecycleReady==='true'");
 await test('A01-direct-registration-and-activation-publish',async()=>{
   assert.equal(await ev(exists(button)),false);
   await click('#register');await wait(exists('[data-plugin-select="review.lifecycle"]'));await click('[data-plugin-select="review.lifecycle"]');await wait(status('未启用'));
   await click('#direct-start');await wait(status('启用中'));
   assert.equal(await disabled(),true);assert.equal(await ev(exists(tab)),false);
   await shot('activating');
   await click('#release-start');await wait(status('已启用'));await wait(exists(tab));await wait(outcome('ok'));
   assert.equal(await disabled(),false);
 });
 await test('A02-busy-owner-survives-view-collapse-and-direct-stop',async()=>{
   await click('.ws-side-dock__toggle');await click(tab);await wait(exists('[data-lifecycle-view]'));
   await click('.ws-side-dock__toggle');await wait("!document.querySelector('[data-lifecycle-view]')");
   await click('#direct-stop');await wait(outcome('ERR_PLUGIN_DEACTIVATE_BLOCKED'));
   assert.equal(await ev(status('已启用')),true);assert.equal(await ev(exists(tab)),true);
   await click('#stop-count');assert.equal(await ev("document.querySelector('#stop-count').textContent"),'0');
   await click('.ws-side-dock__toggle');await click(tab);await wait(exists('[data-lifecycle-view]'));
 });
 await test('A03-direct-stop-intermediate-state-and-view-withdrawal',async()=>{
   await click('#allow');await click('#direct-stop');await wait(status('停用中'));
   assert.equal(await disabled(),true);await wait("!document.querySelector('[data-lifecycle-view]')");
   assert.equal(await ev(exists(tab)),false);
   await shot('deactivating');
   await click('#release-stop');await wait(status('已停用'));await wait(outcome('ok'));
   await click('#stop-count');assert.equal(await ev("document.querySelector('#stop-count').textContent"),'1');
   assert.equal(await disabled(),false);
 });
 await test('A04-existing-plugin-page-toggle-shares-runtime-subscription',async()=>{
   // Catalog now offers two views; previous cases exercise the default card mode.
   await click('[data-plugin-view="list"]');await click('[data-plugin-select="review.lifecycle"]');
   await wait(exists('[aria-label="插件详细介绍"]'));await wait(status('已停用'));
   await click(button);await wait(status('启用中'));assert.equal(await disabled(),true);
   await click('#release-start');await wait(status('已启用'));await wait(exists(tab));assert.equal(await disabled(),false);
 });
 await test('A05-plugin-catalog-view-mode-survives-reload-and-rejects-invalid-state',async()=>{
   const key='ws:preferences:v1:plugin-catalog-view';
   await click('[data-plugin-view="cards"]');
   assert.deepEqual(await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))"),{version:1,viewMode:'cards'});
   await click('[data-plugin-view="list"]');
   assert.deepEqual(await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))"),{version:1,viewMode:'list'});
   await reloadCatalog();
   await wait(exists('[data-plugin-view="list"]'));
   assert.equal(
     await ev("document.querySelector("+JSON.stringify('[data-plugin-view="list"]')+")?.getAttribute('aria-pressed')"),
     'true',
     'saved list mode must restore after a real page reload',
   );

   const invalid=JSON.stringify({version:2,viewMode:'list'});
   await ev("localStorage.setItem("+JSON.stringify(key)+","+JSON.stringify(invalid)+")");
   await reloadCatalog();
   await wait(exists('[data-plugin-view="cards"]'));
   assert.equal(
     await ev("document.querySelector("+JSON.stringify('[data-plugin-view="cards"]')+")?.getAttribute('aria-pressed')"),
     'true',
     'invalid stored preference must safely fall back to cards',
   );
 });
 await test('A06-catalog-category-counts-search-status-and-reset',async()=>{
   const fixture='review.lifecycle';
   const select='[data-plugin-select="'+fixture+'"]';
   const ids=()=>ev("Array.from(document.querySelectorAll('[data-plugin-select]'),e=>e.dataset.pluginSelect)");
   const pressed=sel=>"document.querySelector("+JSON.stringify(sel)+")?.getAttribute('aria-pressed')==='true'";
   await click('#register');await wait(exists(select));
   const all=await ids();
   assert.ok(all.length>1&&all.includes(fixture));
   assert.equal(new Set(all).size,all.length,'each plugin occurs once');
   const counts=await ev("Array.from(document.querySelectorAll('[data-plugin-category]'),e=>({id:e.dataset.pluginCategory,count:Number(e.querySelector('.plugin-manager__category-count').textContent)}))");
   assert.equal(counts.find(c=>c.id==='all')?.count,all.length);
   assert.equal(counts.filter(c=>c.id!=='all').reduce((n,c)=>n+c.count,0),all.length);
   const category='[data-plugin-category="side-panels"]';
   await click(category);await wait(pressed(category));
   assert.ok((await ids()).includes(fixture));
   const input='input[aria-label="搜索插件"]';
   await ev("document.querySelector("+JSON.stringify(input)+").focus()");
   await send('Input.insertText',{text:fixture});
   await wait("document.querySelectorAll('[data-plugin-select]').length===1");
   assert.deepEqual(await ids(),[fixture]);
   const filters='.plugin-manager__filters button';
   const disabledFilter=filters+':nth-child(3)',enabledFilter=filters+':nth-child(2)';
   await click(disabledFilter);await wait(pressed(disabledFilter));
   assert.deepEqual(await ids(),[fixture]);
   await click(enabledFilter);await wait(exists('.plugin-manager__reset'));
   assert.deepEqual(await ids(),[]);
   assert.equal(await ev(exists('[aria-label="插件详细介绍"]')),false);
   await click('.plugin-manager__reset');await wait(pressed('[data-plugin-category="all"]'));
   assert.equal(await ev("document.querySelector("+JSON.stringify(input)+").value"),'');
   assert.equal(await ev(pressed(filters+':nth-child(1)')),true);
   assert.deepEqual(await ids(),all);
   await shot('catalog-cards');
 });
 await test('A07-card-details-uses-shared-view-preference-and-correct-owner',async()=>{
   const key='ws:preferences:v1:plugin-catalog-view';
   const fixture='review.lifecycle',select='[data-plugin-select="'+fixture+'"]';
   const details='.plugin-manager__card:has('+select+') .plugin-manager__details-link';
   await click(details);await wait(exists('[aria-label="插件详细介绍"]'));
   assert.equal(await ev("document.querySelector("+JSON.stringify(select)+")?.getAttribute('aria-pressed')"),'true');
   assert.equal(await ev("document.querySelector('.plugin-manager__detail [data-plugin]')?.dataset.plugin"),fixture);
   assert.deepEqual(await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))"),{version:1,viewMode:'list'});
   await shot('catalog-details');
   await reloadCatalog();
   assert.equal(await ev("document.querySelector("+JSON.stringify('[data-plugin-view="list"]')+")?.getAttribute('aria-pressed')"),'true');
 });
 exit=report.cases.length===7&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'lifecycle-browser.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
