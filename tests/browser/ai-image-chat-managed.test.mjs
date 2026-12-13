// Actual Shell + isolated managed Host + native image store; synthetic Provider.
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {pngFixture} from '../native/helpers/ai-image-fixture.mjs';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});const image=pngFixture(20,12),file=join(dir,'fixture.png');writeFileSync(file,image);
const base64=image.toString('base64'),targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
const pages=targets.filter(t=>t.type==='page'&&t.url===url);assert.equal(pages.length,1);
const ws=new WebSocket(pages[0].webSocketDebuggerUrl),pending=new Map();let seq=0;
await new Promise((r,j)=>{const t=setTimeout(()=>j(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);r();};ws.onerror=()=>j(Error('CDP error'));});
// Observe only sanitized read-side metadata from the real Host. Never retain
// headers, request bodies, image bytes, conversation text or credentials.
const historyResponses=new Map(),historyProbes=[];
function observeHistory(m){
 const p=m.params;
 if(m.method==='Network.responseReceived'){
  const path=new URL(p.response.url).pathname;
  if(!['/api/extensions/ai/read-image-turns','/api/extensions/ai/read-turns'].includes(path))return;
  const row={path,httpStatus:p.response.status,state:'response'};historyResponses.set(p.requestId,row);
 }else if(m.method==='Network.loadingFinished'&&historyResponses.has(p.requestId)){
  const row=historyResponses.get(p.requestId);historyResponses.delete(p.requestId);
  const probe=send('Network.getResponseBody',{requestId:p.requestId}).then(r=>{
   const b=JSON.parse(r.base64Encoded?Buffer.from(r.body,'base64').toString('utf8'):r.body);
   row.state='decoded';row.ready=b.status==='ready';row.revision=Number.isSafeInteger(b.revision)?b.revision:null;
   row.turns=Array.isArray(b.turns)?b.turns.map(t=>({status:['completed','failed','cancelled','unconfirmed','unknown','legacy'].includes(t.status)?t.status:'invalid',user:!!t.user,assistant:!!t.assistant,imageCount:Array.isArray(t.user?.images)?t.user.images.length:0})):null;
  }).catch(()=>{row.state='body-unavailable';}).finally(()=>{console.log('IMAGE_HISTORY_RESPONSE',JSON.stringify(row));});
  historyProbes.push(probe);
 }else if(m.method==='Network.loadingFailed'&&historyResponses.has(p.requestId)){
  const row=historyResponses.get(p.requestId);historyResponses.delete(p.requestId);row.state='loading-failed';console.log('IMAGE_HISTORY_RESPONSE',JSON.stringify(row));
 }
}
ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}else if(m.method)observeHistory(m);};
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},8000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;}
async function wait(expression){for(let i=0;i<160;i++){try{if(await ev('Boolean('+expression+')'))return;}catch{}await new Promise(r=>setTimeout(r,100));}await shot('failure').catch(()=>{});writeFileSync(join(dir,'failure-state.json'),JSON.stringify(await ev('({title:document.title,mode:document.querySelector(".toolbar__mode")?.dataset.mode,plugins:[...document.querySelectorAll("[data-plugin-select]")].map(e=>e.dataset.pluginSelect),selected:[...document.querySelectorAll("[data-plugin]")].map(e=>({id:e.dataset.plugin,active:e.dataset.active})),panel:!!document.querySelector(".ws-ai-chat"),models:[...document.querySelectorAll(".ws-ai-composer__model option")].map(e=>({value:e.value,label:e.textContent})),notice:[...document.querySelectorAll(".ws-ai-chat__notice,.ws-ai-image-notice")].map(e=>e.textContent)})').catch(()=>null),null,2));throw Error('Precondition timeout '+expression);}
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
async function click(s){await wait(q(s)+' && !'+q(s)+'.disabled');assert.equal(await ev('(()=>{const e='+q(s)+';if(!e.getClientRects().length)return false;e.scrollIntoView({block:"nearest",inline:"nearest"});e.click();return true})()'),true);}
async function textClick(s,t){await wait('Array.from(document.querySelectorAll('+JSON.stringify(s)+')).some(e=>e.textContent.includes('+JSON.stringify(t)+')&&!e.disabled&&e.getClientRects().length)');await ev('Array.from(document.querySelectorAll('+JSON.stringify(s)+')).find(e=>e.textContent.includes('+JSON.stringify(t)+')&&!e.disabled&&e.getClientRects().length).click()');}
async function shot(n){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,n+'.png'),Buffer.from(r.data,'base64'));}
const select='.ws-ai-composer__model select',area='.ws-ai-chat textarea',submit='.ws-ai-chat__composer button[type=submit]',input='[data-ai-image-input]',add='button[aria-label="添加图片"]';
const count=n=>'document.querySelectorAll("[data-ai-draft-images] .ws-ai-image-tile").length==='+n;
const choose=async id=>{await ev('(()=>{const e='+q(select)+';Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,'+JSON.stringify(id)+');e.dispatchEvent(new Event("change",{bubbles:true}));})()');};
const catalog={version:2,providers:[{id:'image-fixture',name:'Fixture',protocol:'openai-chat-completions',baseUrl:'https://provider.example/v1',enabled:true,models:[{id:'vision',modelId:'vision',displayName:'Vision',enabled:true,supportsImages:true},{id:'text',modelId:'text',displayName:'Text',enabled:true,supportsImages:false}]}]};
const cases=[];
try{
 await send('Runtime.enable');await send('Page.enable');await send('DOM.enable');await send('Network.enable');await send('Page.navigate',{url});
 await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='demo'");
 await click('#workbench-nav-plugins');
 if(process.env.WS_PLUGIN_CATALOG_INTEGRATION==='1'){
  const ai='[data-plugin-select="weavespace.ai-chat"]',category='[data-plugin-category="side-panels"]';
  await wait(q(ai)+'!==null');
  await click(category);await wait(q(ai)+'!==null && '+q('[data-plugin-select="weavespace.markdown"]')+'===null');
  await click('[data-plugin-view="list"]');await click(ai);
  await wait(q('[aria-label="插件详细介绍"]')+'!==null && '+q('[data-plugin="weavespace.ai-chat"]')+'!==null');
  await shot('catalog-list-ai');
  await click('[data-plugin-view="cards"]');await wait(q('[aria-label="插件卡片列表"]')+'!==null && '+q(ai)+'!==null');
  await click('[data-plugin-category="all"]');await wait(q('[data-plugin-select="weavespace.markdown"]')+'!==null');
  await shot('catalog-cards-all');
  cases.push('catalog category and card/list mode preserve AI plugin identity');
 }
 await click('[data-plugin-select="weavespace.ai-chat"]');await wait(q('[data-plugin="weavespace.ai-chat"]')+'!==null');
 if(await ev(q('[data-plugin="weavespace.ai-chat"]')+'.dataset.active')!=='true')await click('[data-plugin="weavespace.ai-chat"]');
 await wait(q('[data-plugin="weavespace.ai-chat"]')+'.dataset.active==="true"');
 await click('#workbench-nav-projects');await click('.toolbar__mode[data-mode="demo"]');await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
 await wait("window.__wsLifecycle?.()?.mode==='live' && window.__wsLifecycle?.()?.workspaceKey");
 // Fixture-only approved setup through the actual Host HTTP route.
 const configured=await ev('(async()=>{const token=(await(await fetch("/api/session-token")).json()).token;const r=await fetch("/api/extensions/ai/provider-settings-save",{method:"POST",headers:{"content-type":"application/json","x-ws-token":token},body:JSON.stringify('+JSON.stringify({catalog,edits:[{providerId:'image-fixture',operation:'set',secret:'synthetic-browser-key'}],expectedRevision:null})+')});return {status:r.status,body:await r.json()};})()');
 assert.equal(configured.status,200);assert.equal(configured.body.status,'ready');
 await click('.ws-side-dock [aria-label="AI 对话"]');await wait("document.querySelector('.ws-ai-chat__scope select')?.value==='project-a'");
 await wait('Array.from('+q(select)+'?.options??[]).some(o=>o.value==="vision")&&Array.from('+q(select)+'?.options??[]).some(o=>o.value==="text")&&!'+q(select)+'.disabled');
 // Toggle the actual persisted model checkbox, not a mocked client flag.
 await textClick('.ws-ai-chat button','设置');await wait('document.querySelector(".ws-settings")?.open&&document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="ready"');
 const checkbox='[data-provider-model="vision"] [data-model-field="supports-images"]';
 await wait(q(checkbox)+'?.checked===true');await click(checkbox);
 await click('[data-provider-save]');await wait('document.querySelector("[data-provider-notice]")?.textContent.includes("已保存")');
 await click('[data-settings-close]');await wait('!document.querySelector(".ws-settings").open');
 await choose('vision');await textClick('.ws-ai-chat button','新建');await wait(q(add)+'?.disabled===true&&!'+q(area)+'.disabled');
 await textClick('.ws-ai-chat button','设置');await wait('document.querySelector(".ws-settings")?.open&&document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="ready"');
 await wait(q(checkbox)+'?.checked===false');await click(checkbox);
 await click('[data-provider-save]');await wait('document.querySelector("[data-provider-notice]")?.textContent.includes("已保存")');
 await click('[data-settings-close]');await wait('!document.querySelector(".ws-settings").open');
 cases.push('persisted model image checkbox disabled and enabled in settings');
await wait(q(add)+'&&!'+q(add)+'.disabled&&!'+q(area)+'.disabled');
 const doc=await send('DOM.getDocument');const node=await send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:input});
 await send('DOM.setFileInputFiles',{nodeId:node.nodeId,files:[file]});await wait(count(1));
 const inject='(()=>{const data=new DataTransfer(),bytes=Uint8Array.from(atob('+JSON.stringify(base64)+'),c=>c.charCodeAt(0));data.items.add(new File([bytes],"paste.png",{type:"image/png"}));'+q(area)+'.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));})()';
 await ev(inject);await wait(count(2));
 await ev('(()=>{const data=new DataTransfer();data.items.add(new File([Uint8Array.from(atob('+JSON.stringify(base64)+'),c=>c.charCodeAt(0))],"drop.png",{type:"image/png"}));document.querySelector(".ws-ai-composer__surface").dispatchEvent(new DragEvent("drop",{dataTransfer:data,bubbles:true,cancelable:true}));})()');await wait(count(3));
 await click('button[aria-label="移除图片 3"]');await wait(count(2));
 await choose('text');await wait(q(add)+'.disabled&&'+q(submit)+'.disabled');assert.equal(await ev(count(2)),true);
 await choose('vision');await wait('!'+q(submit)+'.disabled');await shot('image-draft');
 cases.push('file input, paste, drop, removal, text-model gate, retained drafts');
 await ev(q(area)+'.focus()');await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
 await wait("document.querySelector('.ws-ai-chat__history')?.textContent.includes('验收回复')");
 await wait("document.querySelector('[data-ai-message-images] button')?.textContent.includes('查看图片')");
 assert.equal(await ev(count(0)),true);
 await click('[data-ai-message-images] button');await wait('document.querySelectorAll("[data-ai-message-images] img").length===2 && Array.from(document.querySelectorAll("[data-ai-message-images] img")).every(x=>x.complete&&x.naturalWidth===20)');
 await click('[data-ai-message-images] button[aria-label="预览图片 1"]');await wait('document.querySelector(".ws-ai-image-dialog")?.open===true');await shot('history-preview');
 await click('button[aria-label="关闭图片预览"]');
 cases.push('image-only Enter send, durable history, actual decoded preview');
 await ev(q(area)+'.focus()');await send('Input.insertText',{text:'follow up'});await click(submit);
 await wait('document.querySelectorAll("[data-ai-turn-status=completed]").length===2');
 await shot('image-follow-up');cases.push('follow-up with historical images');
 const previousSession=await ev('document.querySelector(".ws-ai-chat__sessions select").value');
 // A reload can briefly expose the outgoing document or the initial demo
 // shell before automatic managed-mode restoration. Never click that transient
 // mode or manually repair it: the existing live preference must restore itself.
 const priorDocument=await ev('performance.timeOrigin');
 await send('Page.reload',{ignoreCache:true});
 await wait("performance.timeOrigin!=="+JSON.stringify(priorDocument)+"&&window.__wsLifecycle?.()?.mode==='live'&&!!window.__wsLifecycle?.()?.workspaceKey&&!!document.querySelector('#workbench-nav-projects')");
 await click('#workbench-nav-projects');
 await wait(q('.ws-side-dock [aria-label="AI 对话"]')+'!==null');
 if(!await ev('!!document.querySelector(".ws-ai-chat")'))await click('.ws-side-dock [aria-label="AI 对话"]');
 await wait('document.querySelector(".ws-ai-chat__sessions select")?.value==='+JSON.stringify(previousSession)+' && document.querySelectorAll("[data-ai-turn-status=completed]").length===2');
 await click('[data-ai-message-images] button');await wait('document.querySelectorAll("[data-ai-message-images] img").length===2 && Array.from(document.querySelectorAll("[data-ai-message-images] img")).every(x=>x.complete&&x.naturalWidth===20)');
 await shot('image-reopened');cases.push('renderer restart restores selected conversation and original images');
 await textClick('.ws-ai-chat button','新建');await wait('!'+q(area)+'.disabled');await choose('text');await wait(q(add)+'.disabled');
 await ev(q(area)+'.focus()');await send('Input.insertText',{text:'plain text regression'});await click(submit);
 await wait('document.querySelectorAll("[data-ai-turn-status=completed]").length===1');assert.equal(await ev('document.querySelectorAll("[data-ai-message-images]").length'),0);
 cases.push('new text-model session preserves plain text chat');
 writeFileSync(join(dir,'image-cases.json'),JSON.stringify(cases,null,2));console.log('D13 REAL_CHROME',JSON.stringify(cases));
 }catch(e){
 await shot('failure-final').catch(()=>{});
 const state=await ev('({turns:[...document.querySelectorAll("[data-ai-turn-status]")].map(e=>({status:e.dataset.aiTurnStatus,imageButtons:e.querySelectorAll("[data-ai-message-images] button").length,previews:e.querySelectorAll(".ws-ai-image-strip img").length})),draftImages:document.querySelectorAll("[data-ai-draft-images] img").length,historyBlocked:!!document.querySelector(".ws-ai-chat__actions"),composerDisabled:document.querySelector(".ws-ai-chat textarea")?.disabled??null})').catch(()=>null);
 console.log('IMAGE_HISTORY_DOM',JSON.stringify(state));
 throw e;
 }finally{await Promise.allSettled(historyProbes);ws.close();}
