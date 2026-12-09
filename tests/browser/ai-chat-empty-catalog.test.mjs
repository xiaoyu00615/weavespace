// Real Shell + managed Host + Chrome CDP: empty model catalog first-run state.
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual Shell + managed Host with empty model catalog; no provider request or project save',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],requests:[]};
let ws,seq=0,exit=2;const pending=new Map();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json();};
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expression){for(let i=0;i<120;i++){try{if(await ev(expression))return;}catch{}await delay(100);}throw Error('Precondition timed out: '+expression);}
async function click(sel){const ok=await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()');assert.equal(ok,true,'visible click target '+sel);}
async function clickText(sel,value){const ok=await ev('(()=>{const x=[...document.querySelectorAll('+JSON.stringify(sel)+')].find(e=>e.textContent.includes('+JSON.stringify(value)+' )&&!e.disabled&&e.getClientRects().length);if(!x)return false;x.click();return true})()');assert.equal(ok,true,'click '+value);}
async function openPluginManager(){
 await click('#workbench-nav-plugins');
 await wait('document.querySelector("#workbench-nav-plugins")?.getAttribute("aria-current")==="page"');
 await wait('!!document.querySelector(".plugin-manager__list")');
}
async function togglePlugin(pluginId,on){
 await openPluginManager();
 const row='.plugin-manager__item[data-plugin="'+pluginId+'"]';
 const action='.plugin-manager__action[data-plugin="'+pluginId+'"]';
 await wait('!!document.querySelector('+JSON.stringify(row)+')');
 await click(row);await wait('!!document.querySelector('+JSON.stringify(action)+')');
 const actual=await ev('document.querySelector('+JSON.stringify(action)+')?.dataset.active');
 if(actual!==String(on))await click(action);
 await wait('document.querySelector('+JSON.stringify(action)+')?.dataset.active==='+JSON.stringify(String(on)));
}
async function openPanel(){
 await click('#workbench-nav-projects');
 await wait('document.querySelector("#workbench-nav-projects")?.getAttribute("aria-current")==="page"');
 await wait('Array.from(document.querySelectorAll(".ws-side-dock button")).some(x=>x.getAttribute("aria-label")==="AI 对话")');
 await click('.ws-side-dock [aria-label="AI 对话"]');
 await wait('!!document.querySelector(".ws-ai-chat")');
}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'ai-chat-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
const panel='.ws-ai-chat';
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res();};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'));};});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
  if(m.method==='Network.requestWillBeSent'){const q=m.params.request,path=new URL(q.url).pathname;if(path.startsWith('/api/extensions/ai/'))report.requests.push({method:q.method,path});}
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("!!document.querySelector('.toolbar__mode')");
 const initialMode=await ev("document.querySelector('.toolbar__mode')?.dataset.mode");
 if(initialMode==='demo'){
  await click('.toolbar__mode[data-mode="demo"]');
  await wait('Array.from(document.querySelectorAll(".toolbar__popover")).some(x=>x.getAttribute("aria-label")==="模式"&&!x.hidden)');
  await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
  await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='live'");
 }else assert.equal(initialMode,'live','empty-catalog test requires live Host mode');
 await test('C01-empty-catalog-guidance-is-visible',async()=>{
  await togglePlugin('weavespace.ai-chat',true);
  await openPanel();
  await wait("document.querySelector('.ws-ai-chat__setup[data-context=chat]')?.textContent.includes('尚未配置模型')");
  assert.equal(await ev('document.querySelectorAll(".ws-ai-chat__scope select")[1]?.disabled'),true);
  assert.equal(await ev('document.querySelectorAll(".ws-ai-chat__scope select")[1]?.options.length'),1);
  assert.equal(await ev('document.querySelector(".ws-ai-chat__sessions button")?.disabled'),true);
  assert.equal(await ev('document.querySelector(".ws-ai-chat textarea")?.disabled'),true);
  assert.equal(await ev('[...document.querySelectorAll(".ws-ai-chat button")].find(x=>x.textContent.includes("发送"))?.disabled'),true);
  await shot('empty-catalog-chat');
 });
 await test('C02-settings-explains-next-step-without-secret-input',async()=>{
  await clickText(panel+' button','设置');
  await wait("document.querySelector('.ws-ai-chat__setup[data-context=settings]')?.textContent.includes('尚未配置模型')");
  assert.equal(await ev('!!document.querySelector(".ws-ai-chat input[type=password]")'),false);
  assert.equal(await ev('document.querySelector(".ws-ai-chat__setup[data-context=settings]")?.getAttribute("role")'),'status');
  assert.equal(await ev('document.querySelector(".ws-ai-chat__setup[data-context=settings]")?.textContent.includes("npm run configure:ai")'),true);
  await shot('empty-catalog-settings');
 });
 const forbidden=report.requests.filter(x=>['/api/extensions/ai/create','/api/extensions/ai/send','/api/extensions/ai/credential-status','/api/extensions/ai/credential-set','/api/extensions/ai/connection-test'].includes(x.path));
 assert.deepEqual(forbidden,[],'empty catalog must not create sessions, send prompts, or touch credentials');
 exit=report.cases.length===2&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{
 report.exit=exit;writeFileSync(join(dir,'ai-chat-empty-catalog.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({cases:report.cases,exit}));
 for(const p of pending.values())clearTimeout(p.timer);ws?.close();
}
process.exit(exit);
