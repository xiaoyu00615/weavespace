// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual Shell + managed Host + native session storage; synthetic upstream/vault, no real provider',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[],networkEnd:[]};
let ws,seq=0,exit=2;
let discardDecision=null,discardDialogs=0,stageDecision=null,stageDialogs=0,dialogError=null,denyRead=false,readDenials=0,denyCatalog=false,catalogDenials=0,denyAgentStatus=false,agentStatusDenials=0;
let aiux07UsageSession=null;
const historyReadPaths=['/api/extensions/ai/read-turns','/api/extensions/ai/read-image-turns','/api/extensions/ai/read'];
const turnSendPaths=['/api/extensions/ai/send','/api/extensions/ai/send-images'];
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
 await ev('document.querySelector('+JSON.stringify(sel)+').focus()');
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
   if(denyCatalog&&new URL(m.params.request.url).pathname==='/api/extensions/ai/model-catalog-state'){
    catalogDenials++;void send('Fetch.fulfillRequest',{requestId:id,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   }else if(denyAgentStatus&&new URL(m.params.request.url).pathname==='/api/extensions/ai/agent-status'){
    agentStatusDenials++;void send('Fetch.fulfillRequest',{requestId:id,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   }else if(denyRead&&historyReadPaths.includes(new URL(m.params.request.url).pathname)){
    readDenials++;
    void send('Fetch.fulfillRequest',{requestId:id,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   }else void send('Fetch.continueRequest',{requestId:id});
  }
  if(m.method==='Network.requestWillBeSent'){const q=m.params.request;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({id:m.params.requestId,method:q.method,path,at:m.params.timestamp});}
  if(m.method==='Network.responseReceived'){const q=m.params.response;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.responses.push({id:m.params.requestId,path,status:q.status,at:m.params.timestamp});}
  if((m.method==='Network.loadingFinished'||m.method==='Network.loadingFailed')&&report.requests.some(q=>q.id===m.params.requestId))report.networkEnd.push({id:m.params.requestId,kind:m.method,at:m.params.timestamp,...(m.method==='Network.loadingFailed'?{error:m.params.errorText,canceled:!!m.params.canceled,blocked:m.params.blockedReason}: {})});
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='demo'");
 await test('B01-default-disabled-and-Demo-no-AI-requests',async()=>{
  assert.equal(await ev(exists('.ws-side-dock [aria-label="AI 对话"]')),false);
  await click('#workbench-nav-plugins');
  await wait(exists('[data-plugin-select="weavespace.ai-chat"]'));
  await click('[data-plugin-view="list"]');
  await wait("document.querySelector('[data-plugin-view=\"list\"]')?.getAttribute('aria-pressed')==='true'");
  assert.equal(await ev(exists('.plugin-manager__list-sidebar')),true);
  assert.equal(await ev(exists('.plugin-manager__detail')),true);
  const expectedPlugins=['weavespace.ai-chat','weavespace.diagnostics-page','weavespace.dock-status','weavespace.dsh-ai','weavespace.image-viewer','weavespace.json-tools','weavespace.markdown','weavespace.plaintext','weavespace.plugin-manager','weavespace.profile','weavespace.project-workbench','weavespace.terminal','weavespace.trash-page','weavespace.workspace-summary'].sort();
  const pluginIds=()=>ev("Array.from(document.querySelectorAll('[data-plugin-select]'),e=>e.getAttribute('data-plugin-select')).sort()");
  assert.deepEqual(await pluginIds(),expectedPlugins);
  await click('[data-plugin-select="weavespace.ai-chat"]');
  await wait(text('.plugin-manager__detail','AI 对话'));
  assert.equal(await ev('document.querySelector(\'[data-plugin="weavespace.ai-chat"]\').dataset.active'),'false','selection must not activate plugin');
  await fill('.plugin-manager input[type=search]','AI 对话');
  await wait("document.querySelectorAll('[data-plugin-select]').length===1");
  assert.equal(await ev(exists('[data-plugin-select="weavespace.ai-chat"]')),true);
  await ev("document.querySelector('.plugin-manager input[type=search]').focus()");
  // Real Windows keyboard events: include virtual key codes and verify selection before deletion.
  // No JS value mutation or synthetic change dispatch; React must receive native editing events.
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await wait("(()=>{const x=document.querySelector('.plugin-manager input[type=search]');return x.value==='AI 对话'&&x.selectionStart===0&&x.selectionEnd===x.value.length})()");
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await wait("document.querySelector('.plugin-manager input[type=search]').value===''");
  await wait("document.querySelectorAll('[data-plugin-select]').length==="+expectedPlugins.length);
  assert.deepEqual(await pluginIds(),expectedPlugins);
  await shot('restored-plugin-manager');
  await togglePlugin(true);await openPanel();await wait(text(panel,'无法确认 AI 项目授权列表'));
  assert.equal(report.requests.filter(q=>q.path.startsWith('/api/extensions/ai/')).length,0);
  assert.equal(report.requests.filter(q=>q.path==='/api/session-token').length,0);
  assert.equal(await ev('document.querySelector(".ws-ai-chat__scope select").options.length'),1);
  await shot('demo-disabled');
  const old=await ev('performance.timeOrigin');
  const saved=await ev("JSON.parse(localStorage.getItem('ws:preferences:v1:plugins')).overrides['weavespace.ai-chat']");
  assert.equal(saved,true);
  await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&document.querySelector('.toolbar__mode')?.dataset.mode==='demo'");
  await openPanel();await wait(text(panel,'无法确认 AI 项目授权列表'));
  assert.equal(report.requests.filter(q=>q.path.startsWith('/api/extensions/ai/')).length,0,'restored UI preference cannot authorize Demo transport');
  assert.equal(report.requests.filter(q=>q.path==='/api/session-token').length,0);
  assert.equal(await ev(exists('.ws-side-dock [aria-label="DSH Agent"]')),false);
  await shot('demo-preference-restored-without-transport');
 });
 await test('B02-managed-mode-and-model-settings',async()=>{
  await click('.toolbar__mode[data-mode="demo"]');
  await wait(exists('.toolbar__popover[aria-label=模式]:not([hidden])'));
  await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
  await wait("window.__wsLifecycle?.()?.mode==='live' && window.__wsLifecycle?.()?.workspaceKey");
  await openPanel();
  await wait("document.querySelector('.ws-ai-chat__scope select')?.value==='project-a' && document.querySelector('.ws-ai-composer__model select')?.value==='browser-test'");
  assert.deepEqual(await ev("Array.from(document.querySelector('.ws-ai-chat__scope select').options,o=>o.value)"),['','project-a']);
  const workspace=await ev("fetch('/api/projects').then(r=>r.json())");
  assert.ok(workspace.projects.some(p=>p.projectId==='project-b'&&p.status==='READY'),'unapproved project remains in core workspace');
  const settings='.ws-ai-settings',catalog=settings+' .ws-ai-chat__catalog';
  const openSettings=async()=>{
   await clickText(panel+' button','设置');
   await wait("document.querySelector('.ws-settings')?.open===true&&!!document.querySelector('.ws-ai-settings')");
   await wait(text(settings,'当前 Host 已生效 1 个模型'));
  };
  const closeSettings=async()=>{await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");};
  denyCatalog=true;await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/model-catalog-state',requestStage:'Request'}]});
  await openSettings();await wait(text(catalog,'无法核对持久化目录'));assert.ok(catalogDenials>0);
  assert.equal(await ev(exists(panel+' .ws-ai-chat__catalog')),false,'settings do not replace chat');
  assert.equal(await ev("!!document.querySelector('.ws-ai-chat__composer')"),true);
  assert.deepEqual(await ev("[...document.querySelectorAll('.ws-settings [role=tab]')].map(x=>x.textContent.trim().slice(1))"),await ev("[...document.querySelectorAll('.ws-side-dock__tabs [role=tab]')].map(x=>x.getAttribute('aria-label'))"));
  await wait(text(settings,'未配置'));
  await fill(settings+' input[type=password]','synthetic-browser-key');
  await clickText(settings+' button','保存密钥');await wait(text(settings,'密钥已保存'));
  assert.equal(await ev('document.querySelector(".ws-ai-settings input[type=password]").value'),'');
  await clickText(settings+' button','测试连接');await wait(text(settings,'模型连接测试通过'));
  await shot('settings');
  assert.equal(await ev("document.querySelector('.ws-ai-chat__catalog input[placeholder=\"例如：我的 API 服务\"]').disabled"),true,'unread catalog cannot become replacement');
  assert.equal(await ev("Array.from(document.querySelectorAll('.ws-ai-chat__catalog button')).find(b=>b.textContent==='保存并在重启后应用').disabled"),true);
  denyCatalog=false;await send('Fetch.disable');
  await clickText(catalog+' button','读取当前目录');
  await wait(text(catalog,'https://provider.example/v1/chat/completions'));
  assert.ok(report.responses.some(q=>q.path==='/api/extensions/ai/model-catalog-state'&&q.status===200));
  const requestsBeforeDraft=report.requests.filter(q=>q.path.startsWith('/api/extensions/ai/')).length;
  await fill(catalog+' label input[placeholder="例如：我的 API 服务"]','Draft provider');
  await fill(catalog+' input[placeholder="https://example.com/v1"]','https://draft.example/v1');
  await fill(catalog+' input[placeholder="供应商提供的模型 ID"]','draft-model');
  await clickText(catalog+' button','加入待保存目录');
  await wait(text(catalog,'2/32 项'));
  assert.equal(await ev('document.querySelector(".ws-ai-composer__model select").options.length'),2,'draft must not change active model selector');
  assert.equal(report.requests.filter(q=>q.path.startsWith('/api/extensions/ai/')).length,requestsBeforeDraft,'draft editing must not reach Host');
  await shot('provider-catalog-draft');
  await clickText('.ws-settings [role=tab]','窗格概览');
  await wait(text('.ws-settings [role=tabpanel]:not([hidden])','暂无设置'));
  assert.equal(await ev("document.querySelector('.ws-side-dock__tabs [aria-selected=true]').getAttribute('aria-label')"),'AI 对话');
  await clickText('.ws-settings [role=tab]','AI 对话');
  await wait(text(catalog,'Draft provider'));
  await closeSettings();await openSettings();
  await wait(text(catalog,'2/32 项'));
  await closeSettings();await click('#workbench-nav-plugins');await openPanel();
  await wait("document.querySelector('.ws-ai-composer__model select')?.value==='browser-test'");
  await openSettings();await wait(text(catalog,'Draft provider'));
  await closeSettings();await discard(false);await openSettings();await wait(text(catalog,'Draft provider'));
  await wait(text(catalog,'Draft provider'));
  // Reset while the settings contribution is still mounted: no modal remount
  // may be necessary to restore the verified baseline.
  discardDecision=true;const discardedBefore=discardDialogs;
  await clickText(settings+' button','放弃全部草稿');
  await wait(text(catalog,'1/32 项'));
  assert.equal(discardDialogs,discardedBefore+1);assert.equal(dialogError,null);
  assert.equal(await ev(text(catalog,'Draft provider')),false);
  assert.equal(await ev("document.querySelector('.ws-ai-chat__catalog input[placeholder]')?.disabled"),false);
  await closeSettings();
 });
 await test('B03-new-session-and-confirmed-response',async()=>{
  const setting='.ws-ai-chat__header button[aria-label="设置"]';
  const rect=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(setting)}),r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height,svg:!!e.querySelector('svg'),name:e.getAttribute('aria-label')}})()`);
  assert.equal(rect.svg,true);assert.equal(rect.name,'设置');assert.ok(rect.w<=32&&rect.h<=32);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x,y:rect.y});
  assert.equal(await ev("!!document.querySelector('.ws-ai-action-tooltip')"),false,'tooltip must not open immediately on mouse hover');
  await wait("document.querySelector('.ws-ai-action-tooltip')?.textContent.includes('AI 对话设置')");
  assert.equal(await ev("!!document.querySelector('.ws-ai-chat__header button[aria-describedby]')"),true);
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});await wait("!document.querySelector('.ws-ai-action-tooltip')");
  const newButton=await ev("(()=>{const e=document.querySelector('.ws-ai-chat__sessions button[aria-label=新建会话]');return {svg:!!e?.querySelector('svg'),w:e?.getBoundingClientRect().width}})()");
  assert.equal(newButton.svg,true);assert.ok(newButton.w<=32);
  const navMeasure=async()=>ev(`(()=>{const nav=document.querySelector('.ws-ai-chat__navigation'),h=document.querySelector('.ws-ai-history-frame'),rect=e=>e.getBoundingClientRect();const p=rect(nav.querySelector('.ws-ai-chat__scope')),s=rect(nav.querySelector('.ws-ai-chat__sessions')),r=rect(nav);return {width:r.width,height:r.height,history:rect(h).height,project:{x:p.x,y:p.y,right:p.right,bottom:p.bottom},session:{x:s.x,y:s.y,right:s.right,bottom:s.bottom},controls:[...nav.querySelectorAll('select,button')].map(e=>{const q=rect(e);return {x:q.x,right:q.right,y:q.y,bottom:q.bottom,width:q.width}}),left:r.left,right:r.right,projectValue:nav.querySelector('.ws-ai-chat__scope select').value}})()`);
  const nav=await navMeasure();assert.ok(nav.height<=64,'navigation is at most two compact rows');assert.equal(nav.projectValue,'project-a');
  assert.ok(nav.controls.every(c=>c.width>0&&c.x>=nav.left-1&&c.right<=nav.right+1),'navigation controls remain inside their pane');
  assert.ok(nav.project.bottom<=nav.session.y+1||nav.project.right<=nav.session.x+1,'project and session controls do not overlap');
  const searchButton='.ws-ai-chat__scope button[aria-label="搜索项目"]';
  await click(searchButton);await wait("!!document.querySelector('input[aria-label=搜索项目]')");
  assert.equal(await ev("document.activeElement?.getAttribute('aria-label')"),'搜索项目');
  await fill('input[aria-label="搜索项目"]','project-a');
  const searchLayout=await navMeasure();assert.ok(Math.abs(searchLayout.height-nav.height)<=1&&Math.abs(searchLayout.history-nav.history)<=1,'search must not reflow conversation');
  assert.equal(searchLayout.projectValue,'project-a');
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await wait("!document.querySelector('input[aria-label=搜索项目]')");assert.equal(await ev("document.activeElement?.getAttribute('aria-label')"),'搜索项目');
  await shot('compact-navigation');
  const previousSession=await ev("document.querySelector('.ws-ai-chat__sessions select')?.value??''");
  await clickText(panel+' button','新建');
  await wait("(()=>{const s=document.querySelector('.ws-ai-chat__sessions select'),t=document.querySelector('.ws-ai-chat textarea');return !!s?.value&&s.value!=="+JSON.stringify(previousSession)+"&&!!t&&!t.disabled})()");
  const newSession=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  const composerGeometry=async()=>ev(`(()=>{const f=document.querySelector('.ws-ai-chat__composer'),t=f.querySelector('.ws-ai-composer__toolbar'),a=f.querySelector('textarea'),m=f.querySelector('[role=meter]'),s=f.querySelector('.ws-ai-composer__send'),p=f.querySelector('.ws-ai-composer__model'),rect=e=>e.getBoundingClientRect(),tr=rect(t),fr=rect(f);return {height:fr.height,toolbar:tr.height,width:tr.width,textarea:rect(a).height,oneRow:[p,m,s].every(e=>{const r=rect(e);return r.top>=tr.top-1&&r.bottom<=tr.bottom+1&&r.left>=tr.left-1&&r.right<=tr.right+1}),used:m.dataset.aiInputUsed,limit:m.dataset.aiInputLimit,units:m.getAttribute('aria-valuetext'),footer:!!f.querySelector('.ws-ai-composer__footer'),sendSvg:!!s.querySelector('svg'),modelName:p.querySelector('select').selectedOptions[0].label,modelTitle:p.querySelector('select').title}})()`);
  const idle=await composerGeometry();assert.ok(idle.height<=108&&idle.toolbar<=34&&idle.oneRow,'empty composer must fit compact one-row controls');
  assert.equal(idle.footer,false);assert.equal(idle.sendSvg,true);assert.equal(idle.used,'0');assert.equal(idle.limit,'16384');assert.ok(idle.units.includes('非 Token'));assert.ok(idle.modelName.length>0&&idle.modelTitle.includes('browser-test'));
  await shot('compact-composer-empty');
  // One real pointer gesture; no retry or synthetic value assignment.
   const inputState=()=>ev("(()=>{const t=document.querySelector('.ws-ai-chat textarea'),m=document.querySelector('.ws-ai-input-capacity'),s=document.querySelector('.ws-ai-chat__sessions select');return {present:!!t,focused:document.activeElement===t,disabled:t?.disabled??null,length:t?.value.length??null,exact:t?.value==='浏览器验收问题',used:m?.dataset.aiInputUsed??null,sameSession:s?.value==="+JSON.stringify(newSession)+",state:document.querySelector('.ws-ai-chat__composer')?.dataset.aiComposerState??null,documentFocused:document.hasFocus()}})()");
   report.b03Input={before:await inputState()};
   try{
    assert.equal(report.b03Input.before.length,0,'new session draft starts empty');
    const hit=await ev("(()=>{const t=document.querySelector('.ws-ai-chat textarea');if(!t)return null;const r=t.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,hit:t.contains(document.elementFromPoint(x,y)),visible:r.width>0&&r.height>0}})()");
    report.b03Input.hit=hit;
    assert.ok(hit?.hit&&hit.visible,'actual pointer must hit composer');
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x:hit.x,y:hit.y,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:hit.x,y:hit.y,button:'left',buttons:0,clickCount:1});
    report.b03Input.focus=await inputState();
    assert.equal(report.b03Input.focus.focused,true,'actual composer focus before input');
    assert.equal(report.b03Input.focus.sameSession,true);
    await send('Input.insertText',{text:'浏览器验收问题'});
    // Preserve exact native value AND committed meter.
    await wait("document.querySelector('.ws-ai-chat textarea')?.value==='浏览器验收问题'&&document.querySelector('.ws-ai-input-capacity')?.dataset.aiInputUsed==="+JSON.stringify(String('浏览器验收问题'.length)));
    report.b03Input.after=await inputState();
    assert.equal(report.b03Input.after.sameSession,true);
    console.log('B03 input evidence',JSON.stringify(report.b03Input));
   }catch(e){
    try{report.b03Input.after=await inputState();console.error('B03 input evidence',JSON.stringify(report.b03Input));await shot('B03-input-first-failure');}catch{console.error('B03 input diagnostics unavailable');}
    throw e;
   }
   const typed=await composerGeometry();assert.equal(typed.used,String('浏览器验收问题'.length));assert.equal(typed.limit,idle.limit);assert.ok(typed.height<=108);
  assert.equal(await ev("document.querySelector('.ws-ai-composer__send').disabled"),false);
  await clickText(panel+' button','发送');
  await wait("document.querySelector('.ws-ai-chat__message--assistant [data-ai-chars]')?.dataset.aiChars==='1'");
  assert.equal(await ev("document.querySelector('.ws-ai-chat__message--assistant [data-ai-chars]')?.textContent"),'1 字符','first streamed character is reflected immediately');
  await wait("document.querySelector('.ws-ai-chat__message--assistant [data-ai-chars]')?.dataset.aiChars==='2'");
  assert.equal(await ev("document.querySelector('.ws-ai-chat__message--assistant [data-ai-chars]')?.textContent"),'2 字符','streamed character count accumulates');
  await wait(text('.ws-ai-chat__history','验收回复'));
  await wait("document.querySelector('.ws-ai-chat textarea')?.value==='' && !document.querySelector('.ws-ai-chat textarea')?.disabled && !document.querySelector('.ws-ai-chat__message--assistant strong')?.textContent.includes('生成中')");
  await wait("document.querySelector('.ws-ai-turn__metrics[data-ai-metrics-state=recorded] [data-ai-metric=total-tokens]')?.textContent.includes('5')");
  assert.equal(await ev("document.querySelector('.ws-ai-turn__metrics .ws-ai-turn__status')?.textContent"),'已完成','the streamed response must finish successfully before usage is accepted');
  assert.equal(await ev("document.querySelector('.ws-ai-turn__metrics [data-ai-metric=input-tokens]')?.textContent.includes('输入 3')"),true,'provider input tokens must be rendered');
  assert.equal(await ev("document.querySelector('.ws-ai-turn__metrics [data-ai-metric=output-tokens]')?.textContent.includes('输出 2')"),true,'provider output tokens must be rendered');
  assert.equal(await ev("document.querySelector('.ws-ai-turn__metrics [data-ai-metric=elapsed]')!==null"),true,'measured elapsed time must be rendered');
  assert.equal(await ev("document.querySelector('.ws-ai-chat__message--assistant [data-ai-chars]')?.getAttribute('data-ai-chars')"),'4','assistant character counter must reflect committed output');
  assert.equal(await ev("[...document.querySelectorAll('[data-ai-turn-status=completed] article')].every(c=>!!c.querySelector('.ws-ai-message__header button[aria-label=复制原文] svg')&&!c.querySelector(':scope>.ws-ai-copy'))"),true);
  await shot('chat');
  assert.equal(await ev('document.querySelector(".ws-ai-chat__history").textContent.includes("浏览器验收问题")'),true);
 });
 await test('B04-disable-reenable-preserves-session-and-layout',async()=>{
  await togglePlugin(false);await click('#workbench-nav-projects');
  await wait("!document.querySelector('.ws-side-dock [aria-label=\"AI 对话\"]')");
  await togglePlugin(true);await openPanel();await wait(text('.ws-ai-chat__history','验收回复'));
  await send('Emulation.setDeviceMetricsOverride',{width:900,height:820,deviceScaleFactor:1,mobile:false});
  await delay(100);
  const narrowNav=await ev("(()=>{const n=document.querySelector('.ws-ai-chat__navigation'),r=n.getBoundingClientRect();return {height:r.height,width:r.width,inside:[...n.querySelectorAll('select,button')].every(e=>{const q=e.getBoundingClientRect();return q.width>0&&q.left>=r.left-1&&q.right<=r.right+1})}})()");
  assert.ok(narrowNav.height<=64&&narrowNav.inside,'narrow navigation stays compact and within panel');
  const narrowComposer=await ev("(()=>{const f=document.querySelector('.ws-ai-chat__composer'),r=f.getBoundingClientRect();return {height:r.height,inside:[...f.querySelectorAll('.ws-ai-composer__toolbar select,.ws-ai-composer__toolbar button,[role=meter]')].every(e=>{const q=e.getBoundingClientRect();return q.width>0&&q.left>=r.left-1&&q.right<=r.right+1})}})()");
  assert.ok(narrowComposer.inside&&narrowComposer.height<=140,'narrow composer stays inside panel');
  await delay(200);
  assert.equal(await ev('document.documentElement.scrollWidth<=innerWidth+1'),true);
  await shot('narrow');await send('Emulation.clearDeviceMetricsOverride');
 });
 await test('B05-independent-agent-panel-reads-blocked-host-state',async()=>{
  const agent='.ws-dsh-agent';
  const rail='.ws-side-dock [aria-label="DSH Agent"]';
  const toggle='[data-plugin="weavespace.dsh-ai"]';
  assert.equal(await ev(exists(rail)),false);
  await click('#workbench-nav-plugins');await wait(exists('[data-plugin-select="weavespace.dsh-ai"]'));await click('[data-plugin-select="weavespace.dsh-ai"]');await wait(exists(toggle));await click(toggle);
  await wait('document.querySelector('+JSON.stringify(toggle)+')?.dataset.active==="true"');
  await click('#workbench-nav-projects');await wait(exists(rail));await click(rail);
  await wait(text(agent,'执行隔离尚未通过'));
  assert.equal(await ev('document.querySelector('+JSON.stringify(agent)+')?.dataset.execution'),'blocked');
  assert.equal(await ev('document.querySelector('+JSON.stringify(agent)+')?.querySelector("textarea")===null'),true);
  assert.ok(report.responses.some(q=>q.path==='/api/extensions/ai/agent-status'&&q.status===200));
  await shot('agent-blocked');
  denyAgentStatus=true;await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/agent-status',requestStage:'Request'}]});
  await click(agent+' button[aria-label="刷新 Agent 状态"]');
  await wait(text(agent,'当前项目的 Agent 状态未确认或未授权'));
  assert.equal(await ev('document.querySelector('+JSON.stringify(agent)+')?.dataset.execution'),'blocked');
  assert.equal(await ev('document.querySelector('+JSON.stringify(agent)+')?.querySelector("textarea")===null'),true);
  assert.equal(agentStatusDenials,1,'Agent status failure must be injected exactly once');
  assert.ok(report.responses.some(q=>q.path==='/api/extensions/ai/agent-status'&&q.status===503));
  denyAgentStatus=false;await send('Fetch.disable');
  await click('.ws-side-dock [aria-label="AI 对话"]');await wait(text('.ws-ai-chat__history','验收回复'));
  // Keep the DSH panel active while proving the ordinary chat path can complete another turn.
  const sendsBefore=report.requests.filter(q=>q.path==='/api/extensions/ai/send').length;
  await fill('.ws-ai-chat textarea','DSH 面板激活期间的普通聊天负对照');
  await wait("document.querySelector('.ws-ai-composer__send')?.disabled===false");
  await clickText('.ws-ai-chat button','发送');
  await wait("document.querySelectorAll('.ws-ai-chat__message--assistant [data-ai-chars]').length>=2");
  await wait("document.querySelector('.ws-ai-chat textarea')?.value===''&&!document.querySelector('.ws-ai-chat textarea')?.disabled");
  const sendsAfter=report.requests.filter(q=>q.path==='/api/extensions/ai/send').length;
  assert.equal(sendsAfter,sendsBefore+1,'ordinary AI Chat must complete an additional send while DSH panel is active');
  assert.ok(await ev("document.querySelector('.ws-ai-chat__history').textContent.includes('DSH 面板激活期间的普通聊天负对照')"));
  await click('#workbench-nav-plugins');await wait(exists('[data-plugin-select="weavespace.dsh-ai"]'));await click('[data-plugin-select="weavespace.dsh-ai"]');await wait(exists(toggle));await click(toggle);
  await wait('document.querySelector('+JSON.stringify(toggle)+')?.dataset.active==="false"');
  await click('#workbench-nav-projects');await wait('!document.querySelector('+JSON.stringify(rail)+')');
  await openPanel();await wait(text('.ws-ai-chat__history','验收回复'));
 });
 await test('B06-draft-survives-navigation-collapse-and-blocks-deactivation',async()=>{
  await wait("!document.querySelector('.ws-ai-chat textarea')?.disabled");
  await fill(panel+' textarea','未提交消息验收草稿');
  await wait("document.querySelector('.ws-ai-chat textarea')?.value==='未提交消息验收草稿'");
  await click('#workbench-nav-plugins');await wait(exists('[data-plugin-select="weavespace.ai-chat"]'));
  await click('[data-plugin-select="weavespace.ai-chat"]');
  await click('[data-plugin="weavespace.ai-chat"]');
  await wait("document.body.textContent.includes('暂不能停用')");
  assert.equal(await ev('document.querySelector(\'[data-plugin="weavespace.ai-chat"]\').dataset.active'),'true');
  await openPanel();await wait("document.querySelector('.ws-ai-chat textarea')?.value==='未提交消息验收草稿'");
  await click('.ws-side-dock__toggle');await wait("!document.querySelector('.ws-ai-chat')");
  await click('.ws-side-dock__toggle');await wait("document.querySelector('.ws-ai-chat textarea')?.value==='未提交消息验收草稿'");
  await shot('draft-restored');
  await discard(false);await wait("document.querySelector('.ws-ai-chat textarea')?.value==='未提交消息验收草稿'");
  await discard(true);await wait("document.querySelector('.ws-ai-chat textarea')?.value===''");
  await togglePlugin(false);await togglePlugin(true);await openPanel();
  await wait(text('.ws-ai-chat__history','验收回复'));
 });
 await test('B07-history-failure-blocks-send-explicit-retry-and-session-selection',async()=>{
  await wait("!document.querySelector('.ws-ai-chat textarea')?.disabled");
  const first=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  await clickText(panel+' button','新建');
  await wait("document.querySelector('.ws-ai-chat__sessions select')?.value!=="+JSON.stringify(first)+"&&!document.querySelector('.ws-ai-chat textarea')?.disabled");
  const second=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  assert.ok(second&&second!==first);
  await fill(panel+' textarea','第二个会话的草稿');
  await click('.ws-side-dock__toggle');await wait("!document.querySelector('.ws-ai-chat')");
  const observedHistory=report.requests.filter(q=>historyReadPaths.includes(q.path)).at(-1)?.path;
   assert.ok(observedHistory,'active history route must be observed before fault injection');
   const requestStart=report.requests.length,denialsBefore=readDenials,responseStart=report.responses.length;
   denyRead=true;await send('Fetch.enable',{patterns:historyReadPaths.map(path=>({urlPattern:'*'+path,requestStage:'Request'}))});
  try{
   await click('.ws-side-dock__toggle');await wait(exists(panel));
   for(let i=0;i<120&&(readDenials<=denialsBefore||!report.responses.slice(responseStart).some(q=>q.path===observedHistory&&q.status===503));i++)await delay(100);
   assert.ok(readDenials>denialsBefore&&report.responses.slice(responseStart).some(q=>q.path===observedHistory&&q.status===503),'fresh intercepted history response required');
   await wait(text(panel,'历史未确认 · 暂停发送'));await wait(text(panel,'重试读取历史'));
   assert.equal(await ev(exists('[data-ai-session-summary="unconfirmed"]')),true);
   assert.equal(await ev(exists('[data-ai-context-preview="ready"]')),false);
   assert.equal(await ev("document.querySelector('.ws-ai-chat__sessions select').value"),second);
   assert.equal(await ev("document.querySelector('.ws-ai-chat textarea').value"),'第二个会话的草稿');
   assert.equal(await ev("document.querySelector('.ws-ai-chat button[type=submit]').disabled"),true);
   assert.ok(readDenials>denialsBefore,'history denial must occur in this fault injection');
   assert.ok(report.requests.slice(requestStart).some(q=>q.path===observedHistory),'the observed active turn-history endpoint must be intercepted again');
    assert.ok(report.requests.slice(requestStart).filter(q=>historyReadPaths.includes(q.path)).every(q=>q.path===observedHistory),'history failure must not silently fall back to another protocol');
   const before=report.requests.filter(q=>turnSendPaths.includes(q.path)).length;
   await ev("document.querySelector('.ws-ai-chat__composer').requestSubmit()");
   await delay(150);assert.equal(report.requests.filter(q=>turnSendPaths.includes(q.path)).length,before);
   await shot('history-fail-closed');
  }finally{denyRead=false;await send('Fetch.disable');}
  await clickText(panel+' button','重试读取历史');
  await wait("!document.querySelector('.ws-ai-chat button[type=submit]')?.disabled");
  await clickText(panel+' button','发送');
  await wait(text('.ws-ai-chat__history','验收回复'));
  await wait("document.querySelector('.ws-ai-chat textarea')?.value===''&&!document.querySelector('.ws-ai-chat textarea')?.disabled");
  assert.equal(await ev("document.querySelector('.ws-ai-chat__history').textContent.includes('第二个会话的草稿')"),true);
  await click('#workbench-nav-plugins');await openPanel();
  await wait(text('.ws-ai-chat__history','第二个会话的草稿'));
  assert.equal(await ev("document.querySelector('.ws-ai-chat__sessions select').value"),second);
  await shot('second-session-restored');
 });
 await test('B08-browser-reload-reads-existing-project-session',async()=>{
  assert.equal(await ev("JSON.parse(localStorage.getItem('ws:preferences:v1:plugins')).overrides['weavespace.ai-chat']"),true,'explicit activation saved before reload');
  const old=await ev('performance.timeOrigin');
  await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&window.__wsLifecycle?.()?.mode==='live'&&!!document.querySelector('#workbench-nav-projects')");
  await openPanel();
  await wait("document.querySelector('.ws-ai-chat__sessions select')?.options.length===3&&!document.querySelector('.ws-ai-chat__sessions select')?.disabled");
  assert.equal(await ev(exists('.ws-side-dock [aria-label="DSH Agent"]')),false);
  assert.equal(await ev("JSON.parse(localStorage.getItem('ws:preferences:v1:plugins')).overrides['weavespace.ai-chat']"),true);
  const sessions=await ev("Array.from(document.querySelector('.ws-ai-chat__sessions select').options).map(x=>x.value).filter(Boolean)");
  assert.equal(sessions.length,2);
  const histories=[],metricSnapshots=[];let restoredUsageSession=null;
  for(const session of sessions){
   await ev("(()=>{const e=document.querySelector('.ws-ai-chat__sessions select');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(e,"+JSON.stringify(session)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
   await wait("document.querySelector('.ws-ai-chat__sessions select').value==="+JSON.stringify(session)+"&&!document.querySelector('.ws-ai-chat textarea').disabled");
    const history=await ev("document.querySelector('.ws-ai-chat__history').textContent");
    const articleCount=await ev("document.querySelectorAll('.ws-ai-chat__history article').length");
    assert.equal(articleCount,history.includes('DSH 面板激活期间的普通聊天负对照')?4:2,'restored message count must match the persisted user/assistant messages (two completed turns or one)');
    histories.push(history);
   const metrics=await ev("Array.from(document.querySelectorAll('.ws-ai-turn__metrics'),e=>({state:e.dataset.aiMetricsState,text:e.textContent}))");
   metricSnapshots.push(metrics);
   // B10 targets the original session that received both B03 and B05 turns.
   // A single-turn 3/2 metric is ambiguous because B07 creates another session
   // with the same usage; identify the intended session by its persisted history.
   // Each completed turn persists its own 3/2/5 sidecar. The session-level
   // aggregate (6/4/10) is rendered separately by B10 after selecting this session.
   const recordedTurns=metrics.filter(m=>m.state==='recorded'&&m.text.includes('输入 3')&&m.text.includes('输出 2')&&m.text.includes('合计 5'));
   if(history.includes('浏览器验收问题')&&history.includes('DSH 面板激活期间的普通聊天负对照')&&recordedTurns.length===2)restoredUsageSession=session;
  }
  assert.ok(restoredUsageSession,'the session with the persisted provider usage sidecar must be identified after reload');
  aiux07UsageSession=restoredUsageSession;
  assert.ok(histories.some(h=>h.includes('浏览器验收问题')));assert.ok(histories.some(h=>h.includes('第二个会话的草稿')));assert.ok(histories.some(h=>h.includes('DSH 面板激活期间的普通聊天负对照')),'B05 extra chat turn must survive browser reload');
  assert.ok(metricSnapshots.flat().some(m=>m.state==='recorded'&&m.text.includes('输入 3')&&m.text.includes('输出 2')&&m.text.includes('合计 5')),'reopened session must restore provider usage sidecar');
  await shot('reloaded-project-history');
 });
 await test('B09-modal-model-stage-confirmed-pending-not-active',async()=>{
  const settings='.ws-ai-settings',catalog=settings+' .ws-ai-chat__catalog';
  await clickText(panel+' button','设置');await wait(text(settings,'当前 Host 已生效 1 个模型'));
  await wait(text(catalog,'https://provider.example/v1/chat/completions'));
  await wait("document.querySelector('.ws-ai-chat__catalog input[placeholder]')?.disabled===false");
  await fill(catalog+' input[placeholder="例如：我的 API 服务"]','Pending provider');
  await fill(catalog+' input[placeholder="https://example.com/v1"]','https://pending.example/v1');
  await fill(catalog+' input[placeholder="供应商提供的模型 ID"]','pending-model');
  await clickText(catalog+' button','加入待保存目录');await wait(text(catalog,'草稿有变更，未应用'));
  const requests=()=>report.requests.filter(q=>q.path==='/api/extensions/ai/model-catalog-stage').length;
  const before=requests();
  stageDecision=false;await clickText(catalog+' button','保存并在重启后应用');
  await wait(text(catalog,'草稿有变更，未应用'));
  assert.equal(requests(),before);assert.equal(stageDialogs,1);assert.equal(dialogError,null);
  stageDecision=true;await clickText(catalog+' button','保存并在重启后应用');
  await wait(text(catalog,'已确认保存，等待重启'));
  assert.equal(requests(),before+1);assert.equal(stageDialogs,2);assert.equal(dialogError,null);
  assert.ok(report.responses.some(q=>q.path==='/api/extensions/ai/model-catalog-stage'&&q.status===200));
  assert.equal(await ev('document.querySelector(".ws-ai-composer__model select").options.length'),2,'staged catalog never grants live models');
  await clickText('.ws-settings [role=tab]','窗格概览');await wait(text('.ws-settings [role=tabpanel]:not([hidden])','暂无设置'));
  await clickText('.ws-settings [role=tab]','AI 对话');await wait(text(catalog,'已确认保存，等待重启'));
  await wait(text(settings,'当前 Host 已生效 1 个模型'));
  await shot('approved-pending-restart');
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
  assert.equal(await ev("document.querySelector('.ws-ai-composer__model select').value"),'browser-test');
  const old=await ev('performance.timeOrigin');
  await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&window.__wsLifecycle?.()?.mode==='live'&&!!document.querySelector('#workbench-nav-projects')");
  await openPanel();
  await wait("document.querySelector('.ws-ai-composer__model select')?.value==='browser-test'");
  await clickText(panel+' button','设置');
  await wait("document.querySelector('[data-persisted-catalog]')?.dataset.persistedCatalog==='pending'");
  await wait(text(catalog,'已批准保存 2 个模型'));
  await wait(text(catalog,'Pending provider'));
  await wait(text(catalog,'已确认保存，等待重启'));
  assert.equal(await ev('document.querySelector(".ws-ai-composer__model select").options.length'),2);
  assert.equal(requests(),before+1,'read and browser refresh never repeat approval');
  await shot('pending-recovered-after-browser-reload');
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
 });

 await test('B10-session-usage-and-context-preview-stay-truthful-and-keep-composer-at-bottom',async()=>{
  await openPanel();
  if(await ev("document.querySelector('.ws-ai-chat__sessions select').value")!==aiux07UsageSession){
   await ev("(()=>{const e=document.querySelector('.ws-ai-chat__sessions select');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(e,"+JSON.stringify(aiux07UsageSession)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
  }
  await wait("document.querySelector('.ws-ai-chat__sessions select')?.value==="+JSON.stringify(aiux07UsageSession)+"&&document.querySelector('[data-ai-session-usage=complete]')!==null");
  assert.equal(await ev("document.querySelector('[data-ai-session-summary=complete]')!==null"),true);
  // Compact by default. Opening details must not shrink the scrollable history.
  const collapsed=await ev("(()=>{const d=document.querySelector('.ws-ai-session-summary__details'),h=document.querySelector('.ws-ai-history-frame');return {open:d.open,height:d.getBoundingClientRect().height,history:h.getBoundingClientRect().height,detailVisible:!!d.querySelector('.ws-ai-session-summary__detail-body').getClientRects().length&&d.open}})()");
  assert.equal(collapsed.open,false);assert.ok(collapsed.height<=32,'collapsed usage must be a single compact row');assert.equal(collapsed.detailVisible,false);
  await click('.ws-ai-session-summary__compact');await wait("document.querySelector('.ws-ai-session-summary__details').open");
  const expanded=await ev("(()=>{const d=document.querySelector('.ws-ai-session-summary__details'),h=document.querySelector('.ws-ai-history-frame');return {history:h.getBoundingClientRect().height,height:d.querySelector('.ws-ai-session-summary__detail-body').getBoundingClientRect().height,visible:!!d.querySelector('.ws-ai-session-summary__detail-body').getClientRects().length}})()");
  assert.equal(expanded.visible,true);assert.ok(expanded.height>0);assert.ok(Math.abs(expanded.history-collapsed.history)<=1,'usage popover must not take conversation height');
  await shot('compact-usage-expanded');
  await click('.ws-ai-session-summary__compact');await wait("!document.querySelector('.ws-ai-session-summary__details').open");
  const summary=await ev("document.querySelector('.ws-ai-session-summary')?.textContent||''");
  assert.ok(summary.includes('输入 6')&&summary.includes('输出 4')&&summary.includes('合计 10 Token'));
  assert.ok(summary.includes('模型 Token 窗口：未提供'));
  assert.equal(await ev("document.querySelector('[role=progressbar]')===null"),true);
  assert.equal(await ev("document.querySelector('.ws-ai-session-summary')?.textContent.includes('%')"),false);
  assert.equal(await ev("!!(document.querySelector('.ws-ai-session-summary').compareDocumentPosition(document.querySelector('.ws-ai-chat__composer')) & Node.DOCUMENT_POSITION_FOLLOWING)"),true,'Composer must remain below the usage strip');
  await wait("document.querySelector('.ws-ai-chat textarea')?.value==='' ");
  const historyBytes=await ev("Array.from(document.querySelectorAll('.ws-ai-turn .ws-ai-message__body')).reduce((n,e)=>n+new TextEncoder().encode(e.textContent||'').length,0)");
  await fill(panel+' textarea','  x  ');
  await wait(text('.ws-ai-session-summary','已包含当前草稿'));
  const preview=await ev("document.querySelector('[data-ai-context-preview=ready]')?.textContent||''");
  assert.ok(preview.includes((historyBytes+1)+' B'),'trimmed send content must be the byte-counted preview');
  assert.ok(!preview.includes((historyBytes+5)+' B'),'leading/trailing whitespace is trimmed exactly as in Host send');
  await ev("document.querySelector('.ws-ai-chat textarea').focus()");
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await wait("document.querySelector('.ws-ai-chat textarea')?.value==='' ");
  await shot('session-usage-context');
 });

 await test('B11-session-cumulative-usage-adds-multiple-reported-turns',async()=>{
  await fill(panel+' textarea','usage-second-turn');
  await clickText(panel+' button','发送');
  await wait("document.querySelector('[data-ai-session-usage=\"complete\"]')?.textContent.includes('合计 15')&&document.querySelector('[data-ai-session-usage=\"complete\"]')?.textContent.includes('已报告 3/3 轮')");
  assert.equal(await ev(text('[data-ai-session-usage]','输入 9')),true);
  assert.equal(await ev(text('[data-ai-session-usage]','输出 6')),true);
  assert.equal(await ev(text('[data-ai-session-usage]','合计 15')),true);
  await shot('session-usage-three-reported-turns');
 });
 await test('B12-missing-provider-usage-produces-partial-not-zero',async()=>{
  await fill(panel+' textarea','usage-no-tail');
  await clickText(panel+' button','发送');
  await wait(text('.ws-ai-chat__history','无 Usage 回复'));
  await wait("document.querySelector('[data-ai-session-usage=\"partial\"]')?.textContent.includes('已报告 3/4 轮')");
  assert.equal(await ev(text('[data-ai-session-usage]','输入 9')),true);
  assert.equal(await ev(text('[data-ai-session-usage]','输出 6')),true);
  assert.equal(await ev(text('[data-ai-session-usage]','合计 15')),true);
  assert.equal(await ev(text('[data-ai-session-usage]','未报告 1')),true);
  await shot('session-usage-partial-not-zero');
 });
 await test('B13-partial-session-usage-survives-reload',async()=>{
  const old=await ev('performance.timeOrigin');
  await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&window.__wsLifecycle?.()?.mode==='live'&&!!document.querySelector('#workbench-nav-projects')");
  await openPanel();
  await wait("Array.from(document.querySelectorAll('.ws-ai-chat__sessions select option')).some(o=>o.value==="+JSON.stringify(aiux07UsageSession)+")");
  // Wait for the initially restored session's history read to release the UI lock.
  await wait("document.querySelector('.ws-ai-chat__sessions select')?.disabled===false");
  await ev("(()=>{const e=document.querySelector('.ws-ai-chat__sessions select');const set=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set;set.call(e,"+JSON.stringify(aiux07UsageSession)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await wait("document.querySelector('.ws-ai-chat__sessions select')?.value==="+JSON.stringify(aiux07UsageSession)+"&&!document.querySelector('.ws-ai-chat textarea')?.disabled");
  await wait("document.querySelector('[data-ai-session-usage=\"partial\"]')?.textContent.includes('已报告 3/4 轮')");
  assert.equal(await ev(text('[data-ai-session-usage]','合计 15')),true);
  assert.equal(await ev(text('[data-ai-session-usage]','未报告 1')),true);
  await shot('session-usage-partial-after-reload');
 });
 exit=report.cases.length===13&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);
 // Failure diagnostics only: preserve the original RED/exit and never retry a business operation.
 if(report.cases.some(c=>!c.ok&&c.id==='B12-missing-provider-usage-produces-partial-not-zero')){
  // Only bounded counts/status from the isolated synthetic fixture. Never
  // collect drafts, transcript bodies, headers, URLs with query, or credentials.
  try{
   report.usageFailure=await ev("(()=>{const s=document.querySelector('[data-ai-session-summary]'),u=document.querySelector('[data-ai-session-usage]');const counts=(u?.textContent||'').match(/已报告\\s+(\\d+)\\/(\\d+)\\s*轮/);return {summary:s?.getAttribute('data-ai-session-summary')??null,usage:u?.getAttribute('data-ai-session-usage')??null,reported:counts?Number(counts[1]):null,total:counts?Number(counts[2]):null,turns:document.querySelectorAll('.ws-ai-turn').length,sameSession:document.querySelector('.ws-ai-chat__sessions select')?.value==="+JSON.stringify(aiux07UsageSession)+"}})()");
   report.usageFailure.requests=report.requests.filter(q=>historyReadPaths.includes(q.path)||turnSendPaths.includes(q.path)).slice(-8).map(q=>({path:q.path,status:report.responses.find(r=>r.id===q.id)?.status??null,end:report.networkEnd.find(r=>r.id===q.id)?.kind??null}));
   console.log('B12 failure diagnostics',JSON.stringify(report.usageFailure));
   await shot('usage-B12-first-failure');
  }catch{console.log('B12 failure diagnostics unavailable');}
 }

 if(report.cases.some(c=>!c.ok&&c.id==='B02-managed-mode-and-model-settings')){
  const ended=new Set(report.networkEnd.map(q=>q.id));
  const pendingRequests=report.requests.filter(q=>!ended.has(q.id)).map(q=>({id:q.id,method:q.method,path:q.path,at:q.at}));
  const probes=await Promise.all([['shell',url],['host',process.env.WS_API_TARGET]].map(async ([target,base])=>{
   const start=Date.now();
   try{const u=new URL(base);if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!['5177','5178'].includes(u.port)||u.username||u.password) return {target,result:'not-run'};
    const response=await fetch(new URL('/api/projects',u),{signal:AbortSignal.timeout(2000),redirect:'error',cache:'no-store'});const status=response.status;await response.body?.cancel();return {target,status,elapsedMs:Date.now()-start};
   }catch(error){return {target,error:error?.name??'unknown',elapsedMs:Date.now()-start};}
  }));
  report.failureDiagnostics={pendingRequests,probes};
 }
}
finally{report.exit=exit;writeFileSync(join(dir,'ai-chat-browser.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
