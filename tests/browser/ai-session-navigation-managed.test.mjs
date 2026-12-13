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
 const assertUniqueChat=async()=>{
  assert.deepEqual(await ev("['.ws-ai-chat','.ws-ai-chat__history','.ws-ai-chat__composer','.ws-ai-chat textarea'].map(s=>document.querySelectorAll(s).length)"),[1,1,1,1],'one mounted chat history and composer per selected conversation');
 };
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
  await openPanel();await wait("document.querySelector('.ws-ai-chat__scope select')?.value==='project-a'&&document.querySelector('.ws-ai-chat__composer select[aria-label=模型]')?.value==='browser-test'");
  await clickText(panel+' button','设置');await wait(exists('.ws-ai-settings input[type=password]'));
  await fill('.ws-ai-settings input[type=password]','synthetic-browser-key');await clickText('.ws-ai-settings button','保存密钥');await wait(text('.ws-ai-settings','密钥已保存'));
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
  await clickText(panel+' button','新建');await wait("!!document.querySelector('.ws-ai-chat__sessions select')?.value&&!document.querySelector('.ws-ai-chat textarea')?.disabled");
 });
 await test('AIUX02-B02 first actual turn saved and displayed with send-time user/model names',async()=>{
  await assertUniqueChat();await sendMessage('第一轮😀');await wait(text(history,'验收回复'));await assertUniqueChat();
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
  const narrow=await check();assert.ok(narrow.inside&&narrow.overflow);await shot('layout-narrow');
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

 const input=panel+' textarea',sendButton=panel+' button[type=submit]';
 const countSends=()=>report.requests.filter(q=>q.path==='/api/extensions/ai/send').length;
 const getDraft=()=>ev('document.querySelector('+JSON.stringify(input)+').value');
 // Input.insertText inserts at the caret; an empty insert does not clear.
 // Replace via actual native select-all/delete; verify the resulting value.
 const replaceDraft=async value=>{
  await wait("!!document.querySelector('.ws-ai-chat textarea')&&!document.querySelector('.ws-ai-chat textarea').disabled");
  await ev('document.querySelector('+JSON.stringify(input)+').focus()');
  assert.equal(await ev('document.activeElement===document.querySelector('+JSON.stringify(input)+')'),true,'draft edit target has actual focus');
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8,nativeVirtualKeyCode:8});
  await wait('document.querySelector('+JSON.stringify(input)+').value===""');
  if(value)await send('Input.insertText',{text:value});
  await wait('document.querySelector('+JSON.stringify(input)+').value==='+JSON.stringify(value));
 };

 const ready=()=>wait("!document.querySelector('.ws-ai-chat textarea').disabled");
 const key=async(modifiers=0,repeat=false)=>{
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,text:'\r',unmodifiedText:'\r',modifiers,autoRepeat:repeat});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,modifiers});
 };
 const focus=()=>ev('document.querySelector('+JSON.stringify(input)+').focus()');
 const done=async(n)=>{await wait("!document.querySelector('.ws-ai-chat textarea').disabled&&document.querySelector('.ws-ai-chat textarea').value===''");assert.equal(countSends(),n);assert.equal((await groups()).at(-1).status,'completed');};
 await test('AIUX04-B09 real Enter, Shift+Enter and Ctrl+Enter, exact message body',async()=>{
  let n=countSends();await replaceDraft('keyboard first');await focus();await key();await done(++n);
  await replaceDraft('line one');await focus();await key(8);await wait("document.querySelector('.ws-ai-chat textarea').value==='line one\\n'");
  assert.equal(countSends(),n);await send('Input.insertText',{text:'line two'});assert.equal(await getDraft(),'line one\nline two');
  await key(2);await done(++n);
  assert.equal(await ev("Array.from(document.querySelectorAll('.ws-ai-chat__message--user .ws-ai-message__body')).at(-1).textContent"),'line one\nline two');
  await replaceDraft('   ');await focus();await key();await delay(150);assert.equal(countSends(),n);assert.equal(await ev("document.querySelector('.ws-ai-chat button[type=submit]').disabled"),true);
  await replaceDraft('');await shot('composer-keyboard');
 });
 await test('AIUX04-B10 actual Chromium IME composition candidate does not send; explicit next Enter sends',async()=>{
  const n=countSends();assert.equal(await getDraft(),'');await focus();
  await send('Input.imeSetComposition',{text:'中文',selectionStart:2,selectionEnd:2});
  await wait("document.querySelector('.ws-ai-chat textarea').value.includes('中文')");
  assert.equal(await ev("document.querySelector('.ws-ai-chat button[type=submit]').disabled"),true);
  await ev("document.querySelector('.ws-ai-chat__composer').requestSubmit()");
  // Chromium composition transaction plus explicit native-looking candidate key.
  await ev("document.querySelector('.ws-ai-chat textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true,cancelable:true}))");
  assert.equal(countSends(),n);
  await send('Input.insertText',{text:'中文'});
  await ev("document.querySelector('.ws-ai-chat textarea').dispatchEvent(new KeyboardEvent('keyup',{key:'Enter',code:'Enter',bubbles:true}))");
  await wait("!document.querySelector('.ws-ai-chat button[type=submit]').disabled");
  assert.equal(await getDraft(),'中文');assert.equal(countSends(),n);await key();await done(n+1);
 });
 await test('AIUX04-B11 repeat keys and synchronous double submit make at most one request',async()=>{
  const n=countSends();await replaceDraft('repeat-key');await focus();await key(0,true);await delay(150);
  assert.equal(countSends(),n);assert.equal(await getDraft(),'repeat-key');
  await ev("(()=>{const f=document.querySelector('.ws-ai-chat__composer');f.requestSubmit();f.requestSubmit();})()");
  await done(n+1);
 });
 await test('AIUX04-B12 height grows, clamps, scrolls and shrinks; independent session draft',async()=>{
  const n=countSends(),height=()=>ev("document.querySelector('.ws-ai-chat textarea').getBoundingClientRect().height");
  await replaceDraft('short');await wait("document.querySelector('.ws-ai-chat textarea').getBoundingClientRect().height===48");
  await replaceDraft('one\ntwo\nthree\nfour');await wait("document.querySelector('.ws-ai-chat textarea').getBoundingClientRect().height>48");assert.ok(await height()<176);
  const long=Array.from({length:30},(_,i)=>'line '+i).join('\n');await replaceDraft(long);
  await wait("document.querySelector('.ws-ai-chat textarea').getBoundingClientRect().height===176");
  assert.ok(await ev("(()=>{const e=document.querySelector('.ws-ai-chat textarea');return e.scrollHeight>e.clientHeight&&getComputedStyle(e).overflowY==='auto'})()"));
  await shot('composer-expanded');await replaceDraft('session draft');await wait("document.querySelector('.ws-ai-chat textarea').getBoundingClientRect().height===48");
  const first=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  await clickText(panel+' button','新建');await wait("document.querySelector('.ws-ai-chat__sessions select').value!=="+JSON.stringify(first)+"&&!document.querySelector('.ws-ai-chat textarea').disabled");
  assert.equal(await getDraft(),'');await replaceDraft('other draft');
  const second=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  const select=async(id,expected)=>{await ev("(()=>{const e=document.querySelector('.ws-ai-chat__sessions select');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(id)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
   await wait("document.querySelector('.ws-ai-chat__sessions select').value==="+JSON.stringify(id)+"&&document.querySelector('.ws-ai-chat textarea').value==="+JSON.stringify(expected)+"&&!document.querySelector('.ws-ai-chat textarea').disabled&&!document.querySelector('.ws-ai-chat__history').textContent.includes('正在读取会话')&&!document.querySelector('.ws-ai-chat').textContent.includes('历史未确认 · 暂停发送')");
   await assertUniqueChat();
  };
  await select(first,'session draft');await wait("document.querySelector('.ws-ai-chat textarea').value==='session draft'");await assertUniqueChat();await select(second,'other draft');await wait("document.querySelector('.ws-ai-chat textarea').value==='other draft'");await assertUniqueChat();
  await replaceDraft('');await select(first,'session draft');await replaceDraft('');assert.equal(countSends(),n);
 });
 await test('AIUX04-B13 stop generation and confirm persisted user; next send allowed',async()=>{
  const n=countSends(),cancels=report.requests.filter(q=>q.path==='/api/extensions/ai/cancel').length;await replaceDraft('composer-stop');await focus();await key();
  await wait(exists('[data-ai-turn-status="streaming"] .ws-ai-chat__message--assistant [data-ai-chars="3"]'));
  await click('.ws-ai-composer__send[aria-label="停止生成"]');await ready();
  assert.equal(report.requests.filter(q=>q.path==='/api/extensions/ai/cancel').length,cancels+1);
  assert.equal((await groups()).at(-1).status,'cancelled','durable cancellation before input unlock');
  // Abort disconnect is asynchronous at Host; the actual response may be
  // temporarily unknown. Wait for the durable terminal via explicit reread.
  for(let i=0;i<10&&(await groups()).at(-1)?.status!=='cancelled';i++){
   await delay(300);await click('#workbench-nav-plugins');await openPanel();await ready();
  }
  await wait(exists('[data-ai-turn-status="cancelled"]'));
  assert.deepEqual((await groups()).at(-1),{status:'cancelled',roles:['user']});
  assert.equal(await getDraft(),'');assert.equal(countSends(),n+1);
  await replaceDraft('after stop');await focus();await key();await done(n+2);await shot('composer-after-stop');
 });
 await test('AIUX04-B14 history unconfirmed allows input but all submit paths blocked; retry preserves draft',async()=>{
  const n=countSends();await click('#workbench-nav-plugins');
  denyRead=true;await send('Fetch.enable',{patterns:[{urlPattern:'*/api/extensions/ai/read-turns',requestStage:'Request'}]});
  try{
   await openPanel();await wait(text(panel,'历史未确认 · 暂停发送'));await ready();await replaceDraft('keep locked draft');await focus();await key();await key(2);
   await ev("document.querySelector('.ws-ai-chat__composer').requestSubmit()");await delay(150);
   assert.equal(countSends(),n);assert.equal(await getDraft(),'keep locked draft');assert.equal(await ev("document.querySelector('.ws-ai-chat button[type=submit]').disabled"),true);
  }finally{denyRead=false;await send('Fetch.disable');}
  await clickText(panel+' button','重试读取历史');await wait("!document.querySelector('.ws-ai-chat button[type=submit]').disabled");assert.equal(await getDraft(),'keep locked draft');
  await replaceDraft('');await clickText(panel+' button','设置');await wait("document.querySelector('.ws-settings').open");
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await wait("!document.querySelector('.ws-settings').open");assert.equal(countSends(),n);
 });

 const sessionSelect='.ws-ai-chat__sessions select',modelSelect='.ws-ai-chat__composer select[aria-label="模型"]';
 const selectValue=async(sel,value)=>{
  await wait('!document.querySelector('+JSON.stringify(sel)+').disabled');
  await ev("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await wait('document.querySelector('+JSON.stringify(sel)+').value==='+JSON.stringify(value));
 };
 const confirmedSession=()=>wait("!document.querySelector('.ws-ai-chat textarea').disabled&&!document.querySelector('.ws-ai-chat').textContent.includes('历史未确认 · 暂停发送')");
 const renameTitle=async value=>{
  await wait("!document.querySelector('[aria-label=重命名会话]').disabled");
  await click('button[aria-label="重命名会话"]');await fill('input[aria-label="会话标题"]',value);
  await click('.ws-ai-rename__form button[type=submit]');
  await wait("!document.querySelector('.ws-ai-rename__form')");
  await wait("document.querySelector('.ws-ai-chat__sessions select').selectedOptions[0].textContent.includes("+JSON.stringify(value)+")");
 };
 let firstId,secondId,navSendCount;
 await test('AIUX05-B15 project scope and actual title rename, same name identities, search and Escape',async()=>{
  navSendCount=countSends();
  assert.deepEqual(await ev("Array.from(document.querySelectorAll('.ws-ai-chat__scope select option'),e=>e.value).filter(Boolean)"),['project-a']);
  assert.equal(await ev("document.querySelectorAll('.ws-ai-chat__scope select').length"),1);
  assert.equal(await ev("!!document.querySelector('.ws-ai-chat__composer [data-ai-picker=模型]')"),true);
  firstId=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  await renameTitle('同名验收😀');
  await clickText(panel+' button','新建');await wait("document.querySelector('.ws-ai-chat__sessions select').value!=="+JSON.stringify(firstId));await confirmedSession();
  secondId=await ev("document.querySelector('.ws-ai-chat__sessions select').value");
  await renameTitle('同名验收😀');
  await click('button[aria-label="搜索会话"]');await fill('input[aria-label="搜索会话"]','同名验收');
  await wait("Array.from(document.querySelectorAll('.ws-ai-chat__sessions select option'),e=>e.textContent).filter(t=>t.includes('同名验收')).length===2");
  const matches=await ev("Array.from(document.querySelectorAll('.ws-ai-chat__sessions select option')).filter(e=>e.textContent.includes('同名验收')).map(e=>({id:e.value,label:e.textContent}))");
  assert.deepEqual(new Set(matches.map(x=>x.id)),new Set([firstId,secondId]));assert.notEqual(matches[0].label,matches[1].label);
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await wait("!document.querySelector('input[aria-label=搜索会话]')");
  assert.equal(await ev("document.activeElement.getAttribute('aria-label')"),'搜索会话');assert.equal(countSends(),navSendCount);
  await shot('navigation-title-search');
 });
 await test('AIUX05-B16 per-session model preference and recent order, model search isolated from send',async()=>{
  await selectValue(modelSelect,'browser-test-two');
  await selectValue(sessionSelect,firstId);await confirmedSession();
  await wait("document.querySelector('.ws-ai-chat__composer select[aria-label=模型]').value==='browser-test'");
  await selectValue(sessionSelect,secondId);await confirmedSession();
  await wait("document.querySelector('.ws-ai-chat__composer select[aria-label=模型]').value==='browser-test-two'");
  await wait("document.querySelector('.ws-ai-chat__sessions select').options[1].value==="+JSON.stringify(secondId));
  await click('button[aria-label="搜索模型"]');await fill('input[aria-label="搜索模型"]','synthetic-two');
  await key();assert.equal(countSends(),navSendCount);
  assert.deepEqual(await ev("Array.from(document.querySelectorAll('.ws-ai-chat__composer select option'),e=>e.value).filter(Boolean)"),['browser-test-two']);
  await click('button[aria-label="搜索模型"]');await shot('navigation-model');
 });
 await test('AIUX05-B17 refresh actual project titles and old history, no rename or send replay',async()=>{
  const n=report.requests.filter(q=>q.path==='/api/extensions/ai/rename-session').length;
  const before=await ev('performance.timeOrigin');await send('Page.reload',{ignoreCache:true});
  await wait("performance.timeOrigin!=="+JSON.stringify(before)+"&&window.__wsLifecycle?.()?.mode==='live'");
  await openPanel();await confirmedSession();
  await wait("Array.from(document.querySelectorAll('.ws-ai-chat__sessions select option'),e=>e.textContent).filter(t=>t.includes('同名验收')).length===2");
  await selectValue(sessionSelect,firstId);await confirmedSession();await wait(text(history,'验收回复'));
  assert.equal(countSends(),navSendCount);assert.equal(report.requests.filter(q=>q.path==='/api/extensions/ai/rename-session').length,n);
  assert.equal(await ev(exists('.ws-side-dock [aria-label="DSH Agent"]')),false);await shot('navigation-reloaded');
 });
 exit=report.cases.length===17&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);try{if(ws)await shot('failure');}catch{}}
finally{report.exit=exit;writeFileSync(join(dir,'ai-chat-browser.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
