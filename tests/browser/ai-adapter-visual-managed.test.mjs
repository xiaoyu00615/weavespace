// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual Shell + managed Host + native session storage; synthetic upstream/vault, no real provider',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
let ws,seq=0,exit=2;
let poisonVisuals=false,poisoned=0;
let discardDecision=null,discardDialogs=0,stageDecision=null,stageDialogs=0,dialogError=null,denyRead=false,readDenials=0,denyCatalog=false,catalogDenials=0;
const pending=new Map();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){
 return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<120;i++){try{if(await ev(expr))return;}catch{}await delay(100);}throw Error('Precondition timed out: '+expr);}
async function click(sel){const ok=await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()');assert.equal(ok,true,'visible click target '+sel);}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'ai-chat-'+name+'.png'),Buffer.from(r.data,'base64'));}

async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));exit=1;throw e;}}
const panel='.ws-ai-chat';
const text=(sel,substring)=>'document.querySelector('+JSON.stringify(sel)+')?.textContent.includes('+JSON.stringify(substring)+')';
const exists=sel=>'!!document.querySelector('+JSON.stringify(sel)+')';
async function clickText(sel,value){
 assert.equal(await ev('(()=>{const e=[...document.querySelectorAll('+JSON.stringify(sel)+')].find(e=>e.textContent.includes('+JSON.stringify(value)+')&&!e.disabled&&e.getClientRects().length);if(!e)return false;e.click();return true})()'),true,'click '+value);
}
async function fill(sel,value){
 await ev('(()=>{const e=document.querySelector('+JSON.stringify(sel)+');e.focus();e.select();})()');
 await send('Input.insertText',{text:value});
}
async function discard(accept){
 await wait("Array.from(document.querySelectorAll('.ws-ai-chat button')).some(e=>e.textContent.includes('放弃全部草稿')&&!e.disabled&&e.getClientRects().length)");
 const before=discardDialogs;discardDecision=accept;
 await clickText(panel+' button','放弃全部草稿');
 await wait(exists(panel));
 assert.equal(dialogError,null);assert.equal(discardDialogs,before+1);assert.equal(discardDecision,null);
}
async function openPanel(){
 await click('#workbench-nav-projects');await wait(exists('.ws-side-dock [aria-label="AI 对话"]'));
 await click('.ws-side-dock [aria-label="AI 对话"]');await wait(exists(panel));
}
async function togglePlugin(on){
 await click('#workbench-nav-plugins');
 await wait(exists('[data-plugin-select="weavespace.ai-chat"]'));
 await click('[data-plugin-select="weavespace.ai-chat"]');
 await wait(exists('[data-plugin="weavespace.ai-chat"]'));
 const actual=await ev('document.querySelector(\'[data-plugin="weavespace.ai-chat"]\').dataset.active');
 if(actual!==String(on))await click('[data-plugin="weavespace.ai-chat"]');
 await wait('document.querySelector(\'[data-plugin="weavespace.ai-chat"]\')?.dataset.active==='+JSON.stringify(String(on)));
}
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
  if(m.method==='Page.javascriptDialogOpening'){
   const valid=m.params.type==='confirm'&&m.params.message.includes('放弃所有未发送消息和未提交供应商草稿')&&typeof discardDecision==='boolean';
   const stage=m.params.type==='confirm'&&m.params.message.includes('将完整草稿提交给本机系统确认')&&typeof stageDecision==='boolean';
   if(!valid&&!stage)dialogError='Unexpected dialog: '+m.params.type;
   if(valid)discardDialogs++;if(stage)stageDialogs++;
   const accept=valid?discardDecision:stage?stageDecision:false;discardDecision=null;stageDecision=null;
   void send('Page.handleJavaScriptDialog',{accept}).catch(e=>{dialogError=String(e);});
  }
  if(m.method==='Fetch.requestPaused'){
   const id=m.params.requestId;
   if(poisonVisuals&&new URL(m.params.request.url).pathname==='/api/extensions/ai/model-visuals'){
    poisoned++;
    const body={status:'ready',visuals:[{profileId:'malicious',wireModel:'wire',source:'plugin',visual:{version:1,icon:{viewBox:[0,0,24,24],shapes:[{kind:'path',fill:'none',stroke:'currentColor',strokeWidth:1.6,commands:[['M',1,2]],onload:'window.__visualExecuted=true'}]}}}]};
    void send('Fetch.fulfillRequest',{requestId:id,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify(body)).toString('base64')});
   }else if(denyCatalog&&new URL(m.params.request.url).pathname==='/api/extensions/ai/model-catalog-state'){
    catalogDenials++;void send('Fetch.fulfillRequest',{requestId:id,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   }else if(denyRead&&new URL(m.params.request.url).pathname==='/api/extensions/ai/read'){
    readDenials++;
    void send('Fetch.fulfillRequest',{requestId:id,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   }else void send('Fetch.continueRequest',{requestId:id});
  }
  if(m.method==='Network.requestWillBeSent'){const q=m.params.request;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({id:m.params.requestId,method:q.method,path});}
  if(m.method==='Network.responseReceived'){const q=m.params.response;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.responses.push({id:m.params.requestId,path,status:q.status});}
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='demo'");
 await test('CFG08-B01 actual Shell and V2 Host configuration, live refresh and restart of renderer',async()=>{
  await togglePlugin(true);
  await click('#workbench-nav-projects');await wait(exists('.toolbar__mode[data-mode="demo"]'));
  await click('.toolbar__mode[data-mode="demo"]');await wait(exists('.toolbar__popover[aria-label="模式"]:not([hidden])'));
  await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
  await wait("window.__wsLifecycle?.()?.mode==='live' && window.__wsLifecycle?.()?.workspaceKey");
  const agnesPlugin='weavespace.ai-adapter-agnes';
  async function setAdapter(enabled){
   await click('#workbench-nav-plugins');
   await wait(exists('[data-plugin-select="'+agnesPlugin+'"]'));
   await click('[data-plugin-select="'+agnesPlugin+'"]');
   const selector='[data-plugin="'+agnesPlugin+'"]';
   await wait(exists(selector));
   const active=await ev('document.querySelector('+JSON.stringify(selector)+').dataset.active');
   if(active!==String(enabled))await click(selector);
   await wait('document.querySelector('+JSON.stringify(selector)+')?.dataset.active==='+JSON.stringify(String(enabled)));
  }
  await setAdapter(false);
  await openPanel();await wait("document.querySelector('.ws-ai-composer__model select')?.value==='project-a'");
  assert.deepEqual(await ev("Array.from(document.querySelector('.ws-ai-composer__model select').options,o=>o.value)"),['','project-a']);
  await clickText(panel+' button','设置');
  await wait("document.querySelector('.ws-settings')?.open===true && document.querySelector('[data-provider-load-state]')?.dataset.providerLoadState==='ready'");
  assert.deepEqual(await ev("[...document.querySelectorAll('.ws-settings [role=tab]')].map(x=>x.textContent.trim().slice(1))"),await ev("[...document.querySelectorAll('.ws-side-dock__tabs [role=tab]')].map(x=>x.getAttribute('aria-label'))"));
  assert.ok((await ev("document.querySelector('[aria-label=\\\"当前批准模式\\\"]').textContent")).includes(process.env.WS_CFG08_PERSONAL==='1'?'个人信任':'严格批准'));
  const initialMode=process.env.WS_CFG08_PERSONAL==='1'?'personal':'strict';
  async function selectMode(mode){
   await ev("(()=>{const e=document.querySelector('[data-approval-mode]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(mode)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
   await wait("!document.querySelector('[data-approval-apply]').disabled");
   await click('[data-approval-apply]');
   await wait(text('[data-approval-notice]',mode==='personal'?'个人信任模式已生效':'严格批准模式已生效'));
   await wait("!document.querySelector('[data-provider-phase]')");
  }
  await selectMode(initialMode==='strict'?'personal':'strict');
  await selectMode(initialMode);
  console.log('AI-MODE-PAGE-B01 page switching in both directions with trusted Host response PASS');
  await clickText('.ws-ai-provider-settings button','添加服务商');
  await fill('[data-provider-field=name]','Browser V2');
  await fill('[data-provider-field=url]','https://apihub.agnes-ai.cn/v1');
  await fill('[data-provider-field=key]','invalid-fixture-key');
  await click('[data-provider-discover]');await wait(text('[data-provider-probe-notice]','HTTP 401'));
  assert.ok((await ev("document.querySelector('[data-provider-probe-notice]').textContent")).includes('耗时'));
  assert.ok(!(await ev("document.querySelector('[data-provider-probe-notice]').textContent")).includes('invalid-fixture-key'));
  console.log('AI-DIAG-B01 actual Shell + Host HTTP 401 and safe latency displayed PASS');
  await fill('[data-provider-field=key]','network-fixture-key');
  await click('[data-provider-discover]');await wait(text('[data-provider-probe-notice]','ECONNREFUSED'));
  const detail=await ev("document.querySelector('[data-provider-probe-notice]').textContent");assert.ok(detail.includes('未收到 HTTP 响应')&&!detail.includes('network-fixture-key')&&!detail.includes('private'));
  console.log('AI-DIAG-B02 actual Shell + Host network cause displayed without fake HTTP or private data PASS');
  await fill('[data-provider-field=key]','synthetic-browser-key');
  await click('[data-provider-discover]');await wait(text('[data-provider-probe-notice]','模型列表获取成功'));
  await clickText('.ws-ai-provider-model button','agnes-3.0-flash');
  await clickText('.ws-ai-provider-model button','synthetic-two');
  await wait("document.querySelectorAll('[data-provider-model]').length===2");
  await click('[data-model-test]');await wait(text('[data-provider-probe-notice]','SSE_FRAME_AFTER_STOP'));
  await wait(text('[data-provider-probe-notice]','适配器：openai-compatible'));
  console.log('AI-AGNES-TAIL-B01 disabled plugin rejects observed Agnes trailer with precise diagnostic PASS');
  await click('[data-provider-save]');await wait(text('[data-provider-notice]','已保存'));
  assert.equal(await ev("document.querySelector('[data-provider-field=key]').value"),'');
  await shot('v2-settings');
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
  await setAdapter(true);
  await shot('agnes-adapter-plugin');
  await openPanel();
  await clickText(panel+' button','设置');
  await wait("document.querySelector('.ws-settings')?.open===true && document.querySelector('[data-provider-load-state]')?.dataset.providerLoadState==='ready'");
  await click('[data-model-test]');await wait(text('[data-provider-probe-notice]','连接测试通过'));
  await wait(text('[data-provider-probe-notice]','适配器：agnes-3.0-flash'));
  console.log('AI-AGNES-TAIL-B02 enabled plugin accepts observed Agnes trailer PASS');
  console.log('AI-ADAPTER-PLUGIN-B01 Host plugin toggle changes actual probe adapter without editing credentials or models PASS');
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
  const modelSelect=".ws-ai-composer__model select";
  await wait("document.querySelectorAll('.ws-ai-composer__model select')[1]?.options.length===3&&!document.querySelectorAll('.ws-ai-composer__model select')[1].disabled");
  const id=await ev("Array.from(document.querySelectorAll('.ws-ai-composer__model select')[1].options).find(o=>o.textContent.includes('agnes-3.0-flash')).value");
  await ev("(()=>{const e=document.querySelectorAll('.ws-ai-composer__model select')[1];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(id)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await clickText(panel+' button','新建');
  await wait("!document.querySelector('.ws-ai-chat textarea').disabled&&!!document.querySelector('.ws-ai-chat__sessions select').value");
  await fill('.ws-ai-chat textarea','CFG08 browser question');
  await wait("!document.querySelector('.ws-ai-chat__composer button[type=submit]').disabled");
  await click('.ws-ai-chat__composer button[type=submit]');
  await wait(text('.ws-ai-chat__history','验收回复'));
  await wait("!document.querySelector('.ws-ai-chat textarea').disabled");
  const old=await ev('performance.timeOrigin');
  await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&window.__wsLifecycle?.()?.mode==='live'&&!!document.querySelector('#workbench-nav-projects')");
  await openPanel();
  await wait("document.querySelectorAll('.ws-ai-composer__model select')[1]?.value==="+JSON.stringify(id)+"&&document.querySelector('.ws-ai-chat__history').textContent.includes('验收回复')");
  assert.ok(report.responses.some(r=>r.path==='/api/extensions/ai/provider-settings-save'&&r.status===200));
  assert.ok(report.responses.some(r=>r.path==='/api/extensions/ai/send'&&r.status===200));
  assert.equal(report.requests.filter(r=>r.path==='/api/extensions/ai/provider-settings-save').length,1);
  assert.equal(await ev(exists('.ws-side-dock [aria-label="DSH Agent"]')),false);
  await shot('v2-restored');
 });

 const assistantIcon='.ws-ai-chat__history .ws-ai-chat__message--assistant [data-ai-identity-icon]';
 const historyNames=()=>ev("Array.from(document.querySelectorAll('.ws-ai-chat__history article strong'),e=>e.textContent)");
 const historyText=()=>ev("Array.from(document.querySelectorAll('.ws-ai-chat__history article div'),e=>e.textContent)");
 const iconSource=source=>wait('document.querySelector('+JSON.stringify(assistantIcon)+')?.dataset.aiIdentityIcon==='+JSON.stringify(source));
 const setVisualAdapter=async enabled=>{
  const id='weavespace.ai-adapter-agnes',select='[data-plugin-select="'+id+'"]',toggle='[data-plugin="'+id+'"]';
  await click('#workbench-nav-plugins');await wait(exists(select));await click(select);await wait(exists(toggle));
  if(await ev('document.querySelector('+JSON.stringify(toggle)+').dataset.active')!==String(enabled))await click(toggle);
  await wait('document.querySelector('+JSON.stringify(toggle)+')?.dataset.active==='+JSON.stringify(String(enabled)));
  await openPanel();await wait(text('.ws-ai-chat__history','验收回复'));
 };
 let namesBefore,bodyBefore,sendCount;
 await test('AIUX02A-B02 actual plugin SVG and user icon on persisted history',async()=>{
  await iconSource('plugin');
  assert.equal(await ev(exists('.ws-ai-chat__message--user [data-ai-identity-icon="user"]')),true);
  assert.equal(await ev('document.querySelector('+JSON.stringify(assistantIcon)+').getAttribute("width")'),'18');
  assert.deepEqual(await ev('Array.from(document.querySelector('+JSON.stringify(assistantIcon)+').children,e=>e.localName)'),['path','path']);
  namesBefore=await historyNames();bodyBefore=await historyText();
  assert.ok(namesBefore.some(n=>n.includes('agnes-3.0-flash')));
  sendCount=report.requests.filter(r=>r.path==='/api/extensions/ai/send').length;
  await shot('visual-active');
 });
 await test('AIUX02A-B03 actual disable and reload fallback without history mutation or resend',async()=>{
  await setVisualAdapter(false);await iconSource('default');
  assert.deepEqual(await historyNames(),namesBefore);assert.deepEqual(await historyText(),bodyBefore);
  assert.equal(await ev('document.querySelector('+JSON.stringify(assistantIcon)+').querySelector("rect")!==null'),true);
  await shot('visual-disabled');
  const old=await ev('performance.timeOrigin');await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&window.__wsLifecycle?.()?.mode==='live'");
  await openPanel();await wait(text('.ws-ai-chat__history','验收回复'));await iconSource('default');
  assert.deepEqual(await historyNames(),namesBefore);
  assert.equal(report.requests.filter(r=>r.path==='/api/extensions/ai/send').length,sendCount);
  await shot('visual-disabled-reloaded');
 });
 await test('AIUX02A-B04 actual reenable and hostile visual response never inserts unsafe SVG',async()=>{
  await setVisualAdapter(true);await iconSource('plugin');
  assert.deepEqual(await historyNames(),namesBefore);await shot('visual-reenabled');
  await click('#workbench-nav-plugins');
  poisonVisuals=true;await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/model-visuals',requestStage:'Request'}]});
  try{
   await openPanel();await wait(text('.ws-ai-chat__history','验收回复'));await iconSource('default');
   for(let i=0;i<100&&poisoned===0;i++)await delay(100);
   assert.ok(poisoned>0);
   assert.equal(await ev("!!window.__visualExecuted"),false);
   assert.equal(await ev("!!document.querySelector('.ws-ai-chat__history svg [onload],.ws-ai-chat__history svg foreignObject,.ws-ai-chat__history svg script,.ws-ai-chat__history svg [href]')"),false);
   assert.deepEqual(await historyText(),bodyBefore);assert.deepEqual(await historyNames(),namesBefore);
   assert.equal(report.requests.filter(r=>r.path==='/api/extensions/ai/send').length,sendCount);
   assert.equal(await ev("document.querySelector('.ws-ai-chat textarea').disabled"),false);await shot('visual-malicious-fallback');
  }finally{poisonVisuals=false;await send('Fetch.disable');}
  await click('#workbench-nav-plugins');await openPanel();await iconSource('plugin');
  assert.deepEqual(await historyNames(),namesBefore);
  assert.equal(await ev(exists('.ws-side-dock [aria-label="DSH Agent"]')),false);
 });
 exit=report.cases.length===4&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);try{if(ws)await shot('visual-failure');}catch{}}
finally{report.exit=exit;writeFileSync(join(dir,'ai-chat-browser.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
