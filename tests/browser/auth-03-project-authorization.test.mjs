/**
 * AUTH-03 project authorization settings UI in a real browser (headless Chrome CDP).
 * Host fixture: tools/browser/auth-03-managed-host.mjs (real createShellServer +
 * readAiStartup composition on a synthetic development Store; approval/vault stubs).
 * Covers: baseline manage view, waiting state, every outcome notice via intercepted
 * edit response, real UI commit/revoke through the real Host, read-only fallback,
 * and absence of paths/tokens/receipts from the page.
 */
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});

const report={
 scope:'real Shell + managed Host fixture (real composition, memory vault + approval stub) + headless Chrome CDP',
 head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
 cases:[],screenshots:[],
};
let ws,seq=0,exit=2;
const pending=new Map(),events=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json();};
function send(method,params={}){
 return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},10000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr,ms=15000){const end=Date.now()+ms;let last;while(Date.now()<end){try{if(await ev(expr))return;}catch(e){last=e;}await delay(150);}throw Error('Precondition timed out: '+expr+(last?' ('+last.message+')':''));}
async function click(sel){const ok=await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()');assert.equal(ok,true,'visible click '+sel);}
async function clickText(sel,text){const ok=await ev('(()=>{const e=[...document.querySelectorAll('+JSON.stringify(sel)+')].find(e=>e.textContent.includes('+JSON.stringify(text)+')&&!e.disabled&&e.getClientRects().length);if(!e)return false;e.click();return true})()');assert.equal(ok,true,'visible click text '+text);}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});const file=join(dir,name);writeFileSync(file,Buffer.from(r.data,'base64'));report.screenshots.push(name);}
async function waitEvent(method,predicate,ms=8000){
 const end=Date.now()+ms;
 while(Date.now()<end){
  const i=events.findIndex(e=>e.method===method&&(!predicate||predicate(e.params)));
  if(i>=0)return events.splice(i,1)[0].params;
  await delay(50);
 }
 throw Error('Event timeout '+method);
}
async function test(id,fn){
 try{const facts=await fn();report.cases.push({id,pass:true,facts});console.log(id,'PASS');}
 catch(e){report.cases.push({id,pass:false,error:String(e).slice(0,800)});console.error(id,'FAIL',String(e));exit=1;throw e;}
}

const auth='.ws-ai-authorization';
const facts=()=>ev(`(()=>{
 const section=document.querySelector('.ws-ai-authorization');
 if(!section)return null;
 const rows=[...section.querySelectorAll('li')].map(li=>({
  name:li.querySelector('span')?.textContent??'',
  state:li.querySelector('.ws-ai-authorization__actions span')?.textContent??li.querySelector('span:last-child')?.textContent??'',
  button:li.querySelector('button')?.textContent??null,
  disabled:li.querySelector('button')?.disabled??null,
 }));
 return {
  text:section.innerText.replace(/\\s+/g,' ').trim(),
  manages:section.innerText.includes('管理当前工作台的普通 AI 项目授权'),
  readonly:section.innerText.includes('仅查看当前工作台的普通 AI 项目授权'),
  rows,
  notice:section.querySelector('.ws-ai-authorization__notice')?.textContent??null,
  buttonsInRows:section.querySelectorAll('li button').length,
  allDisabled:rows.length>0&&rows.every(r=>r.disabled===true),
 };
})()`);
const leaks=()=>ev(`(()=>{
 const text=document.body.innerText,html=document.body.innerHTML;
 const hits=[];
 if(/[A-Za-z]:\\\\|AppData|\\\\Users\\\\/.test(text))hits.push('path-in-text');
 if(/rootToken|ai-dev-bootstrap-|WeaveSpace\\/AI\\/v1|ws-auth03-browser-/.test(html))hits.push('secret-marker-in-html');
 if(/\\b[a-f0-9]{64}\\b/.test(text))hits.push('64hex-in-text');
 if(text.includes('v1:')||/ai-dev-bootstrap-[0-9a-f]/.test(html))hits.push('receipt-in-page');
 return hits;
})()`);
async function clickRow(name,label){
 const ok=await ev(`(()=>{
  const li=[...document.querySelectorAll('.ws-ai-authorization li')].find(li=>li.querySelector('span')?.textContent===${JSON.stringify(name)});
  const b=li?.querySelector('button');
  if(!b||b.disabled||!b.getClientRects().length||!b.textContent.includes(${JSON.stringify(label)}))return false;
  b.click();return true;
 })()`);
 assert.equal(ok,true,'click row '+name+' '+label);
}
async function fulfill(id,httpStatus,outcome){
 await send('Fetch.fulfillRequest',{
  requestId:id,responseCode:httpStatus,
  responseHeaders:[{name:'Content-Type',value:'application/json'}],
  body:Buffer.from(JSON.stringify({status:outcome})).toString('base64'),
 });
}

try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),6000);ws.onopen=()=>{clearTimeout(t);res();};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP connect error'));};});
 ws.onmessage=e=>{
  const m=JSON.parse(e.data),p=pending.get(m.id);
  if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
  if(m.method)events.push({method:m.method,params:m.params});
 };
 async function openAuthPanel(){
  await wait("!!document.querySelector('.toolbar__mode')",30000);
  const mode=await ev("document.querySelector('.toolbar__mode')?.dataset.mode");
  if(mode!=='live'){
   await click('.toolbar__mode');
   await wait("!!document.querySelector('.toolbar__popover[aria-label=\"模式\"]:not([hidden])')");
   await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
   await wait("window.__wsLifecycle?.()?.mode==='live'",20000);
  }
  await wait("window.__wsLifecycle?.()?.mode==='live'&&!!window.__wsLifecycle?.()?.workspaceKey",15000);
  await click('#workbench-nav-plugins');
  await wait("!!document.querySelector('[data-plugin=\"weavespace.ai-chat\"]')");
  if(await ev("document.querySelector('[data-plugin=\"weavespace.ai-chat\"]').dataset.active")!=='true'){
   await click('[data-plugin="weavespace.ai-chat"]');
   await wait("document.querySelector('[data-plugin=\"weavespace.ai-chat\"]')?.dataset.active==='true'");
  }
  await click('#workbench-nav-projects');
  await wait("!!document.querySelector('.ws-side-dock')");
  if(await ev("document.querySelector('.ws-side-dock')?.dataset.expanded==='false'")){
   await click('.ws-side-dock__toggle');
   await wait("document.querySelector('.ws-side-dock')?.dataset.expanded==='true'");
  }
  await wait("!!document.querySelector('.ws-side-dock [aria-label=\"AI 对话\"]')");
  await click('.ws-side-dock [aria-label="AI 对话"]');
  await wait("!!document.querySelector('.ws-ai-chat')");
  await clickText('.ws-ai-chat button','设置');
  await wait("document.querySelector('.ws-settings')?.open===true&&!!document.querySelector('.ws-ai-authorization')");
  await click('.ws-ai-authorization > button');
  await wait("document.querySelector('.ws-ai-authorization > button')?.getAttribute('aria-expanded')==='true'");
 }
 await openAuthPanel();
 await wait("document.querySelector('ul[aria-label=\"项目授权管理\"]')!==null");

 await test('AUTH03-UI-01 baseline manage view from real Host',async()=>{
  const f=await facts();
  assert.equal(f.manages,true);assert.equal(f.readonly,false);
  assert.deepEqual(f.rows.map(r=>[r.name,r.state,r.button,r.disabled]),[
   ['A','已授权','撤销授权',false],['B','未授权','允许 AI 访问',false],
  ]);
  assert.deepEqual(await leaks(),[]);
  await shot('auth03-browser-baseline.png');
  return {rows:f.rows,text:f.text};
 });

 await test('AUTH03-UI-02 waiting state and every outcome notice',async()=>{
  const expectations=[
   ['unchanged',200,'项目授权状态未变化。'],
   ['conflict',409,'项目授权已被其他操作更新，请核对后重试。'],
   ['busy',409,'当前项目有进行中的 AI 请求或操作，请结束后重试。'],
   ['denied',403,'未获批准，项目授权未改变。'],
   ['unknown',503,'结果未确认，该项目已被暂停 AI 访问；请刷新并核对。'],
   ['unavailable',503,'授权管理当前不可用（需 development Store、Host 持有锁并启用 --project-authorization）。'],
   ['invalid',400,'请求无效，项目授权未改变。'],
   ['committed',200,'项目授权已更新。'],
  ];
  await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/project-authorization-edit',requestStage:'Request'}]});
  const results=[];
  try{
   for(const [outcome,status,notice] of expectations){
    events.length=0;
    await clickRow('B','允许 AI 访问');
    const paused=await waitEvent('Fetch.requestPaused',p=>p.request.url.endsWith('/project-authorization-edit'));
    await wait("(()=>{const li=[...document.querySelectorAll('.ws-ai-authorization li')].find(li=>li.querySelector('span')?.textContent==='B');const b=li?.querySelector('button');return b?.textContent==='等待确认…'&&b.disabled})()");
    const during=await facts();
    assert.equal(during.allDisabled,true,'all row buttons disabled while waiting');
    await fulfill(paused.requestId,status,outcome);
    await wait(`document.querySelector('.ws-ai-authorization__notice')?.textContent===${JSON.stringify(notice)}`);
    await delay(250);
    await wait("(()=>{const body=document.querySelector('.ws-ai-authorization__body');if(!body||!body.querySelector('ul[aria-label=\"项目授权管理\"]'))return false;if(body.innerText.includes('正在读取项目授权'))return false;const li=[...body.querySelectorAll('li')].find(li=>li.querySelector('span')?.textContent==='B');const b=li?.querySelector('button');return b?.textContent==='允许 AI 访问'&&!b.disabled})()");
    const after=await facts();
    assert.equal(after.rows.find(r=>r.name==='B').state,'未授权');
    if(outcome==='busy')await shot('auth03-browser-busy.png');
    results.push({outcome,status,notice,pendingButton:'等待确认…',allDisabled:during.allDisabled,pass:true});
   }
  }finally{await send('Fetch.disable');}
  assert.deepEqual(await leaks(),[]);
  return {outcomes:results};
 });

 await test('AUTH03-UI-03 real UI grant and revoke commit through the wired Host',async()=>{
  await clickRow('B','允许 AI 访问');
  await wait("document.querySelector('.ws-ai-authorization__notice')?.textContent==='项目授权已更新。'");
  await wait("(()=>{const rows=[...document.querySelectorAll('.ws-ai-authorization li')];const b=rows.find(li=>li.querySelector('span')?.textContent==='B');return b?.querySelector('.ws-ai-authorization__actions span')?.textContent==='已授权'&&b.querySelector('button')?.textContent==='撤销授权'})()");
  const granted=await facts();
  assert.deepEqual(granted.rows.map(r=>[r.name,r.state,r.button]),[['A','已授权','撤销授权'],['B','已授权','撤销授权']]);
  await shot('auth03-browser-after-grant.png');

  await clickRow('A','撤销授权');
  await wait("(()=>{const rows=[...document.querySelectorAll('.ws-ai-authorization li')];const a=rows.find(li=>li.querySelector('span')?.textContent==='A');return a?.querySelector('.ws-ai-authorization__actions span')?.textContent==='未授权'&&a.querySelector('button')?.textContent==='允许 AI 访问'})()");
  const revoked=await facts();
  assert.equal(revoked.notice,'项目授权已更新。');
  assert.deepEqual(revoked.rows.map(r=>[r.name,r.state,r.button]),[['A','未授权','允许 AI 访问'],['B','已授权','撤销授权']]);
  assert.deepEqual(await leaks(),[]);
  await shot('auth03-browser-after-revoke.png');
  return {granted:granted.rows,revoked:revoked.rows,notice:revoked.notice};
 });

 await test('AUTH03-UI-04 manage unavailable falls back to read-only view',async()=>{
  await send('Page.reload',{ignoreCache:true});
  await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/project-authorization-manage',requestStage:'Request'}]});
  let fallback;
  try{
   events.length=0;
   await openAuthPanel();
   const paused=await waitEvent('Fetch.requestPaused',p=>p.request.url.endsWith('/project-authorization-manage'));
   await send('Fetch.fulfillRequest',{requestId:paused.requestId,responseCode:501,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   await wait("document.querySelector('.ws-ai-authorization')?.innerText.includes('仅查看当前工作台的普通 AI 项目授权')");
   await wait("!!document.querySelector('.ws-ai-authorization ul[aria-label=\"项目授权状态\"]')");
   const f=await facts();
   assert.equal(f.readonly,true);assert.equal(f.manages,false);assert.equal(f.buttonsInRows,0);
   assert.deepEqual(f.rows.map(r=>[r.name,r.state,r.button]),[['A','未授权',null],['B','已授权',null]]);
   assert.deepEqual(await leaks(),[]);
   await shot('auth03-browser-readonly.png');
   fallback={text:f.text,rows:f.rows,buttonsInRows:f.buttonsInRows};
  }finally{await send('Fetch.disable');}
  await clickText('.ws-ai-authorization__body button','刷新授权状态');
  await wait("!!document.querySelector('ul[aria-label=\"项目授权管理\"]')");
  await wait("document.querySelector('.ws-ai-authorization')?.innerText.includes('管理当前工作台的普通 AI 项目授权')");
  const restored=await facts();
  assert.equal(restored.manages,true);assert.equal(restored.readonly,false);
  assert.deepEqual(restored.rows.map(r=>[r.name,r.state,r.button]),[['A','未授权','允许 AI 访问'],['B','已授权','撤销授权']]);
  return {fallback,restoredRows:restored.rows};
 });

 report.status=report.cases.every(c=>c.pass)?'PASS':'FAIL';
 exit=report.status==='PASS'?0:1;
}catch(e){
 report.error=String(e).slice(0,1200);
 report.status='FAIL';
 exit=1;
}finally{
 try{ws?.close();}catch{}
 writeFileSync(join(dir,'auth-03-browser.json'),JSON.stringify(report,null,2));
 console.log('browser_status='+report.status);
}
process.exit(exit);
