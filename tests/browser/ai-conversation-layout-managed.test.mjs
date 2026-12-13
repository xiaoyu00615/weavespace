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
let discardDecision=null,discardDialogs=0,stageDecision=null,stageDialogs=0,dialogError=null,denyRead=false,readDenials=0,denyCatalog=false,catalogDenials=0;
const pending=new Map();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){
 return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<120;i++){try{if(await ev(expr))return;}catch{}await delay(100);}throw Error('Precondition timed out: '+expr);}
async function click(sel){
 await wait(exists(sel));await ev('document.querySelector('+JSON.stringify(sel)+').scrollIntoView({block:"nearest",inline:"nearest"})');
 const rect=await ev('(()=>{const e=document.querySelector('+JSON.stringify(sel)+'),r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,hit:e.contains(document.elementFromPoint(x,y))&&!e.disabled}})()');
 assert.equal(rect.hit,true,'visible mouse hit '+sel);
 await send('Input.dispatchMouseEvent',{type:'mousePressed',x:rect.x,y:rect.y,button:'left',clickCount:1});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:rect.x,y:rect.y,button:'left',clickCount:1});
}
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
   }else if(denyRead&&new URL(m.params.request.url).pathname==='/api/extensions/ai/read-turns'){
    readDenials++;
    void send('Fetch.fulfillRequest',{requestId:id,responseCode:503,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({status:'unavailable'})).toString('base64')});
   }else void send('Fetch.continueRequest',{requestId:id});
  }
  if(m.method==='Network.requestWillBeSent'){const q=m.params.request;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({id:m.params.requestId,method:q.method,path});}
  if(m.method==='Network.responseReceived'){const q=m.params.response;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.responses.push({id:m.params.requestId,path,status:q.status});}
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='demo'");

 const profileNav='[data-primary-nav="plugin:weavespace.profile:profile"]';
 const setName=async(value)=>{
  await click(profileNav);await wait(exists('[data-profile-name]'));
  await click('[data-profile-name]');
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.insertText',{text:value});
  await wait('document.querySelector("[data-profile-name]").value==='+JSON.stringify(value));
  await click('[data-profile-save]');
  await wait('document.querySelector("[data-profile-feedback]")?.dataset.profileFeedback==="saved"');
 };
 const history='.ws-ai-chat__history';
 const names=()=>ev('Array.from(document.querySelectorAll(".ws-ai-chat__history article strong"),x=>x.textContent)');
 const sendMessage=async(value)=>{
  await wait("!document.querySelector('.ws-ai-chat textarea')?.disabled");
  await fill(panel+' textarea',value);
  await wait("!document.querySelector('.ws-ai-chat button[type=submit]')?.disabled");
  await click(panel+' button[type=submit]');
  await wait("document.querySelector('.ws-ai-chat textarea')?.value===''&&!document.querySelector('.ws-ai-chat textarea')?.disabled&&!document.querySelector('.ws-ai-chat__message--assistant:last-child strong')?.textContent.includes('生成中')");
 };
 await test('AIUX02-B01 profile saved, Demo denied, managed mode with real synthetic model',async()=>{
  await setName('鱼玖');await togglePlugin(true);await openPanel();
  await wait(text(panel,'无法确认 AI 项目授权列表'));
  assert.equal(report.requests.filter(q=>q.path.startsWith('/api/extensions/ai/')).length,0);
  await click('.toolbar__mode[data-mode="demo"]');await wait(exists('.toolbar__popover[aria-label=模式]:not([hidden])'));
  await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
  await wait("window.__wsLifecycle?.()?.mode==='live'&&window.__wsLifecycle?.()?.workspaceKey");
  await openPanel();await wait("document.querySelector('.ws-ai-chat__scope select')?.value==='project-a'&&document.querySelector('.ws-ai-composer__model select')?.value==='browser-test'");
  await clickText(panel+' button','设置');await wait(exists('.ws-ai-settings input[type=password]'));
  await fill('.ws-ai-settings input[type=password]','synthetic-browser-key');await clickText('.ws-ai-settings button','保存密钥');await wait(text('.ws-ai-settings','密钥已保存'));
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
  await clickText(panel+' button','新建');await wait("!!document.querySelector('.ws-ai-chat__sessions select')?.value&&!document.querySelector('.ws-ai-chat textarea')?.disabled");
 });
 await test('AIUX02-B02 first actual turn saved and displayed with send-time user/model names',async()=>{
  await sendMessage('第一轮😀');await wait(text(history,'验收回复'));
  assert.deepEqual(await names(),['鱼玖','Browser test']);await shot('first-turn');
 });
 await test('AIUX02-B03 rename only affects later messages; prior name remains',async()=>{
  await setName('新名称');await openPanel();await wait(text(history,'第一轮😀'));
  assert.deepEqual(await names(),['鱼玖','Browser test']);
  await sendMessage('第二轮');await wait(text(history,'第二轮'));
  assert.deepEqual(await names(),['鱼玖','Browser test','新名称','Browser test']);await shot('renamed-turn');
 });
 await test('AIUX02-B04 read-turns failure blocks send; no downgrade or automatic replay',async()=>{
  await click('#workbench-nav-plugins');
  denyRead=true;await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/read-turns',requestStage:'Request'}]});
  try{
   await openPanel();await wait(text(panel,'历史未确认 · 暂停发送'));assert.ok(readDenials>0);
   assert.equal(await ev("document.querySelector('.ws-ai-chat button[type=submit]').disabled"),true);
   const before=report.requests.filter(q=>q.path==='/api/extensions/ai/send').length;
   await ev("document.querySelector('.ws-ai-chat__composer').requestSubmit()");await delay(150);
   assert.equal(report.requests.filter(q=>q.path==='/api/extensions/ai/send').length,before);
   assert.equal(report.requests.filter(q=>q.path==='/api/extensions/ai/read').length,0);await shot('history-blocked');
  }finally{denyRead=false;await send('Fetch.disable');}
  await clickText(panel+' button','重试读取历史');await wait(text(history,'第二轮'));
  assert.deepEqual(await names(),['鱼玖','Browser test','新名称','Browser test']);
 });
 await test('AIUX02-B05 refresh and real project history restore identities; DSH stays disabled',async()=>{
  const prior=await ev('performance.timeOrigin');await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(prior)+"&&window.__wsLifecycle?.()?.mode==='live'");
  await openPanel();await wait(text(history,'第二轮'));
  assert.deepEqual(await names(),['鱼玖','Browser test','新名称','Browser test']);
  assert.equal(await ev(exists('.ws-side-dock [aria-label="DSH Agent"]')),false);
  assert.equal(report.requests.filter(q=>q.path==='/api/extensions/ai/send').length,2);
  assert.ok(report.responses.some(q=>q.path==='/api/extensions/ai/read-turns'&&q.status===200));await shot('restored');
 });

 const groups=()=>ev("Array.from(document.querySelectorAll('[data-ai-turn]'),e=>({status:e.dataset.aiTurnStatus,roles:Array.from(e.querySelectorAll('article'),a=>a.classList.contains('ws-ai-chat__message--user')?'user':'assistant')}))");
 const resize=async key=>{
  await ev("document.querySelector('.ws-side-dock__resize').focus()");
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code:key,windowsVirtualKeyCode:key==='Home'?36:35,nativeVirtualKeyCode:key==='Home'?36:35});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:key==='Home'?36:35,nativeVirtualKeyCode:key==='Home'?36:35});
 };
 await test('AIUX03-B06 true persisted groups and failed turn isolation',async()=>{
  assert.deepEqual(await groups(),[{status:'completed',roles:['user','assistant']},{status:'completed',roles:['user','assistant']}]);
  await sendMessage('layout-fail');await wait(exists('[data-ai-turn-status="failed"]'));
  await sendMessage('layout-markdown');await wait(exists('.ws-ai-markdown__table'));
  assert.deepEqual((await groups()).map(x=>x.status),['completed','completed','failed','completed']);
  assert.deepEqual((await groups())[2].roles,['user']);
  assert.ok(await ev("Array.from(document.querySelectorAll('[data-ai-turn-status=completed] time')).every(t=>Number.isFinite(Date.parse(t.dateTime)))"));
  assert.equal(await ev("document.querySelector('[data-ai-turn] [data-ai-chars]').dataset.aiChars"),'4');
 });
 await test('AIUX03-B07 actual wide/narrow layout and safe Markdown DOM',async()=>{
  await resize('End');await wait("document.querySelector('.ws-ai-chat').clientWidth>420");
  const check=()=>ev("(()=>{const g=document.querySelector('[data-ai-turn-status=completed]'),u=g.querySelector('.ws-ai-chat__message--user'),a=g.querySelector('.ws-ai-chat__message--assistant'),gr=g.getBoundingClientRect(),ur=u.getBoundingClientRect(),ar=a.getBoundingClientRect();return {user:getComputedStyle(u).backgroundColor,model:getComputedStyle(a).backgroundColor,inside:ur.right<=gr.right&&ar.left>=gr.left,align:ur.right>ar.right||ur.left>ar.left,overflow:document.querySelector('.ws-ai-chat__history').scrollWidth<=document.querySelector('.ws-ai-chat__history').clientWidth+1}})()");
  const wide=await check();assert.equal(wide.user,'rgb(239, 240, 242)');assert.equal(wide.model,'rgb(247, 247, 248)');assert.ok(wide.inside&&wide.align&&wide.overflow);
  await shot('layout-wide');
  await resize('Home');await wait("document.querySelector('.ws-ai-chat').clientWidth<300");
  const narrow=await check();console.log('AIUX03-B07 layout measurements',JSON.stringify({wide,narrow}));assert.ok(narrow.inside&&narrow.align&&narrow.overflow);await shot('layout-narrow');
  assert.equal(await ev("!!document.querySelector('.ws-ai-markdown script,.ws-ai-markdown img,.ws-ai-markdown iframe,.ws-ai-markdown a[href=\"/api/session-token\"]')"),false);
  assert.equal(await ev("!!window.__layoutInjected"),false);
  assert.equal(await ev("document.querySelector('.ws-ai-markdown a').getAttribute('rel')"),'noopener noreferrer');
  assert.equal(await ev("!!document.querySelector('.ws-ai-markdown pre code')"),true);
  assert.equal(await ev("document.querySelector('.ws-ai-markdown pre').scrollWidth>document.querySelector('.ws-ai-markdown pre').clientWidth"),true);
  await resize('End');await wait("document.querySelector('.ws-ai-chat').clientWidth>420");
 });
 await test('AIUX03-B08 code copy, live character count and user-controlled scroll',async()=>{
  await send('Browser.grantPermissions',{origin:new URL(url).origin,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
  await click('.ws-ai-markdown__code button');
  await wait(text('.ws-ai-markdown__code','已复制'));
  const expected=await ev("document.querySelector('.ws-ai-markdown__code code').textContent");
  assert.equal(await ev('navigator.clipboard.readText()'),expected);
  await fill(panel+' textarea','layout-stream');
  await wait("!document.querySelector('.ws-ai-chat button[type=submit]')?.disabled");
  await click(panel+' button[type=submit]');
  await wait(exists('[data-ai-turn-status="streaming"] .ws-ai-chat__message--assistant [data-ai-chars="3"]'));
  await ev("document.querySelector('.ws-ai-chat__history').scrollTop=0");
  await wait(exists('.ws-ai-history__bottom'));
  await wait(exists('[data-ai-turn-status="streaming"] .ws-ai-chat__message--assistant [data-ai-chars="8"]'));
  assert.ok(await ev("document.querySelector('.ws-ai-chat__history').scrollTop<48"));
  await click('.ws-ai-history__bottom');
  await wait("!document.querySelector('.ws-ai-history__bottom')");
  await wait("!document.querySelector('.ws-ai-chat textarea').disabled");
  assert.equal((await groups()).at(-1).status,'completed');
  assert.equal(await ev("Array.from(document.querySelectorAll('[data-ai-turn]')).at(-1).querySelector('.ws-ai-chat__message--assistant [data-ai-chars]').dataset.aiChars"),'12');
  await shot('layout-stream-final');
 });
 exit=report.cases.length===8&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);try{if(ws)await shot('failure');}catch{}}
finally{report.exit=exit;writeFileSync(join(dir,'ai-chat-browser.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
