// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual Shell Demo then disposable legacy Host / Chrome CDP; no Managed or hardware',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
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
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'browser158-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function snapshot(label){
 const s=await ev(`(()=>{const q=s=>document.querySelector(s),rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom}};
 const d=q('.ws-dock'),t=q('.ws-dock__toggle'),ed=q('.editor__area'),p=q('.dock-status-panel');
 return {nav:q('.nav__item[aria-current=page]')?.id,dock:!!d,expanded:t?.getAttribute('aria-expanded')??null,body:!!p,status:p?.innerText??null,selected:[...document.querySelectorAll('.ws-dock [role=tab][aria-selected=true]')].map(x=>x.textContent),panelCount:document.querySelectorAll('.ws-dock [role=tabpanel]:not([hidden])').length,
 editor:ed?.value??null,footer:q('.editor__footer')?.innerText??null,dirty:!!q('.statusbar__dirty'),notice:q('.statusbar__notice')?.innerText??null,mode:q('.toolbar__mode')?.dataset.mode??null,groups:[...document.querySelectorAll('.pane[data-group-id]')].map(x=>x.getAttribute('data-group-id')),editorRect:rect(ed),workspaceRect:rect(q('.ws-dock-content')),dockRect:rect(d),bodyHeight:rect(q('.ws-dock__body'))?.h??null,resizeRect:rect(q('.ws-dock__resize')),mainRect:rect(q('.main')),viewport:{w:innerWidth,h:innerHeight},scrollWidth:document.documentElement.scrollWidth};
 })()`);
 report.snapshots.push({label,...s});return s;
}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
  if(m.method==='Network.requestWillBeSent'){const q=m.params.request;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({id:m.params.requestId,method:q.method,path});}
  if(m.method==='Network.responseReceived'){const q=m.params.response;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.responses.push({id:m.params.requestId,path,status:q.status});}
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("!!document.querySelector('.ws-dock__toggle')");
 await test('D01-collapsed-default',async()=>{const s=await snapshot('initial');assert.equal(s.expanded,'false');assert.equal(s.body,false);assert.ok(s.dockRect.h>0&&s.workspaceRect.h>0);});
 await test('D02-provider-content-and-collapse',async()=>{await click('.ws-dock__toggle');await wait("!!document.querySelector('.dock-status-panel')");const s=await snapshot('expanded');assert.equal(s.expanded,'true');assert.match(s.status,/可见窗格/);assert.deepEqual(s.selected,['工作区状态']);assert.equal(s.panelCount,1);assert.ok(s.workspaceRect.bottom<=s.dockRect.y+1);await shot('expanded');await click('.ws-dock__toggle');await wait("!document.querySelector('.dock-status-panel')");assert.equal((await snapshot('collapsed')).expanded,'false');});
 await test('D03-pointer-and-keyboard-resize-persists-height',async()=>{
   await click('.ws-dock__toggle');await wait("!!document.querySelector('.dock-status-panel')");
   const before=await snapshot('resize-start');assert.ok(before.bodyHeight>=88);assert.ok(before.resizeRect?.h>=10,'resize handle must have a usable hitbox');
   const start=before.bodyHeight,point={x:before.resizeRect.x+before.resizeRect.w/2,y:before.resizeRect.y+before.resizeRect.h/2};
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',buttons:1,clickCount:1});
   await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y-55,button:'left',buttons:1});
   await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y-55,button:'left',buttons:0,clickCount:1});
   await wait("Math.round(document.querySelector('.ws-dock__body')?.getBoundingClientRect().height)>"+(start+20));
   const dragged=await snapshot('resize-pointer');assert.ok(dragged.bodyHeight>start+20);
   const key= 'ws:preferences:v1:bottom-dock-height';
   const saved=await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))?.height??null");
   assert.equal(saved,dragged.bodyHeight,'pointer release must persist exact preferred body height');
   await ev("document.querySelector('.ws-dock__resize').focus()");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
   await wait("Math.round(document.querySelector('.ws-dock__body')?.getBoundingClientRect().height)<"+dragged.bodyHeight);
   const keyboard=await snapshot('resize-keyboard');assert.ok(keyboard.bodyHeight<dragged.bodyHeight);
   const savedKeyboard=await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))?.height??null");
   assert.equal(savedKeyboard,keyboard.bodyHeight,'keyboard resize must persist the new height');
   await click('.ws-dock__toggle');await wait("document.querySelector('.ws-dock__toggle')?.getAttribute('aria-expanded')==='false'");
   // CDP Page.reload acknowledges before the old DOM is necessarily gone.
   // Do not let the pre-reload toggle satisfy the new-page readiness gate.
   const previousOrigin=await ev('performance.timeOrigin');
   await send('Page.reload',{ignoreCache:true});
   await wait("performance.timeOrigin!=="+JSON.stringify(previousOrigin)+"&&document.readyState==='complete'&&(()=>{const t=document.querySelector('.ws-dock__toggle'),m=document.querySelector('.toolbar__mode[data-mode=demo]');return !!t&&!!m&&t.isConnected&&m.isConnected&&t.getClientRects().length>0&&m.getClientRects().length>0&&t.getAttribute('aria-expanded')==='false'&&!document.querySelector('.dock-status-panel')})()");
   const reloadedOrigin=await ev('performance.timeOrigin');
   assert.notEqual(reloadedOrigin,previousOrigin,'resize persistence must be tested on a new page');
   report.reload={previousOrigin,reloadedOrigin};
   console.log('D03 fresh collapsed page after reload',JSON.stringify(report.reload));
   await click('.ws-dock__toggle');await wait("!!document.querySelector('.dock-status-panel')");
   const restored=await snapshot('resize-reloaded');assert.equal(restored.bodyHeight,savedKeyboard);
   // Leave the dock in its original collapsed state so the following dirty-buffer
   // case starts from its own precondition rather than inheriting this test's UI state.
   await click('.ws-dock__toggle');await wait("document.querySelector('.ws-dock__toggle')?.getAttribute('aria-expanded')==='false'");
 });
 // The old Demo tree supplies a relative path, but demo client looks up node.id.
 // Do not modify product code or bypass the UI to hide that baseline mismatch.
 await test('D03-dirty-buffer-and-layout-continuity',async()=>{
   assert.equal(process.env.WS_DOCK158_LIVE,'1','isolated live Host is required for real buffer check');
   await click('.toolbar__mode[data-mode="demo"]');
   await wait("!!document.querySelector('.toolbar__popover[aria-label=模式]:not([hidden])')");
   await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
   await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='live' && [...document.querySelectorAll('.tree__name')].some(x=>x.textContent==='dock-fixture.md')");
   const opened=await ev("(()=>{const x=[...document.querySelectorAll('.tree__name')].find(x=>x.textContent==='dock-fixture.md');if(!x)return false;x.closest('.tree__row').click();return true})()");
   assert.equal(opened,true);
   await wait("!!document.querySelector('.editor__area')");
   assert.match((await snapshot('fixture-open')).editor,/# Dock owned fixture/);
   await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
   await send('Input.insertText',{text:'\nDOCK_VALIDATION_DIRTY'});
   await wait("document.querySelector('.editor__area')?.value.includes('DOCK_VALIDATION_DIRTY') && !!document.querySelector('.statusbar__dirty')");
   for(let i=0;i<60&&!report.responses.some(q=>q.path==='/api/edit'&&q.status===200);i++)await delay(100);
   assert.ok(report.responses.some(q=>q.path==='/api/edit'&&q.status===200),'real Host edit response required');
   await wait("document.querySelector('.editor__footer')?.textContent.includes('未保存')");
   const before=await snapshot('dirty-before');assert.equal(before.dirty,true);assert.match(before.footer,/未保存/);
   await click('.ws-dock__toggle');await wait("!!document.querySelector('.dock-status-panel')");
   const after=await snapshot('dirty-expanded');assert.equal(after.editor,before.editor);assert.deepEqual(after.groups,before.groups);assert.equal(after.footer,before.footer);assert.equal(after.dirty,true);assert.ok(after.workspaceRect.bottom<=after.dockRect.y+1);
   // Restore the collapsed starting state; the following lifecycle case owns its own toggle.
   await click('.ws-dock__toggle');await wait("document.querySelector('.ws-dock__toggle')?.getAttribute('aria-expanded')==='false'");
 });
 await test('D04-independent-pages-and-plugin-lifecycle',async()=>{const before=await snapshot('before-navigation');assert.equal(before.dirty,true,'D03 must establish a genuine dirty document');assert.match(before.editor,/DOCK_VALIDATION_DIRTY/);await click('#workbench-nav-plugins');await wait("!!document.querySelector('[data-plugin-select=\"weavespace.dock-status\"]')");await click('[data-plugin-select="weavespace.dock-status"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.dock-status\"]')");assert.equal((await snapshot('plugin-page')).dock,false);await click('[data-plugin="weavespace.dock-status"]');await wait("document.querySelector('[data-plugin=\"weavespace.dock-status\"]')?.dataset.active==='false'");await click('#workbench-nav-projects');await wait("!document.querySelector('.ws-dock')");const off=await snapshot('disabled');assert.equal(off.dock,false);assert.equal(off.editor,before.editor);assert.equal(off.dirty,true);assert.deepEqual(off.groups,before.groups);await click('#workbench-nav-plugins');await wait("!!document.querySelector('[data-plugin-select=\"weavespace.dock-status\"]')");await click('[data-plugin-select="weavespace.dock-status"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.dock-status\"]')");await click('[data-plugin="weavespace.dock-status"]');await wait("document.querySelector('[data-plugin=\"weavespace.dock-status\"]')?.dataset.active==='true'");await click('#workbench-nav-projects');await wait("!!document.querySelector('.ws-dock__toggle')");const on=await snapshot('reenabled');assert.equal(on.expanded,'false');assert.equal(on.editor,before.editor);assert.equal(on.dirty,true);assert.deepEqual(on.groups,before.groups);});
 await test('D05-narrow-layout',async()=>{await send('Emulation.setDeviceMetricsOverride',{width:700,height:820,deviceScaleFactor:1,mobile:false});await delay(150);await click('.ws-dock__toggle');await wait("!!document.querySelector('.dock-status-panel')");const s=await snapshot('narrow');assert.ok(s.workspaceRect.w>0&&s.workspaceRect.h>0&&s.dockRect.h>0);assert.ok(s.dockRect.bottom<=s.mainRect.bottom+1);assert.ok(s.workspaceRect.bottom<=s.dockRect.y+1);await shot('narrow');});
 await test('D05a-provider-remount-observes-viewport-and-noop-drag-keeps-preferred-height',async()=>{
   const prefKey='ws:preferences:v1:bottom-dock-height';
   const stored=()=>ev("JSON.parse(localStorage.getItem("+JSON.stringify(prefKey)+")||'{}').height");
   const actual=()=>ev("Math.round(document.querySelector('.ws-dock__body').getBoundingClientRect().height)");
   const limit=()=>ev("Number(document.querySelector('.ws-dock__resize').getAttribute('aria-valuemax'))");
   const correctLimit="(()=>{const d=document.querySelector('.ws-dock'),r=document.querySelector('.ws-dock__resize'),h=document.querySelector('.ws-dock__header');if(!d||!r||!h)return false;const chrome=Math.ceil(h.getBoundingClientRect().height)+Math.ceil(r.getBoundingClientRect().height)+parseFloat(getComputedStyle(d).borderTopWidth);return Number(r.getAttribute('aria-valuemax'))===Math.max(88,Math.min(420,Math.floor(d.parentElement.clientHeight*0.45)-chrome))})()";
   await send('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false});
   await wait(correctLimit);await ev("document.querySelector('.ws-dock__resize').focus()");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'End',code:'End',windowsVirtualKeyCode:35});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'End',code:'End',windowsVirtualKeyCode:35});
   const preferred=await stored();assert.equal(preferred,await limit());assert.ok(preferred>120);
   await click('#workbench-nav-plugins');
   await wait("!document.querySelector('.ws-dock')");
   await send('Emulation.setDeviceMetricsOverride',{width:700,height:520,deviceScaleFactor:1,mobile:false});
   await click('#workbench-nav-projects');await wait(correctLimit);
   const smaller=await limit();assert.ok(smaller<preferred);assert.equal(await actual(),smaller);assert.equal(await stored(),preferred);
   const r=await snapshot('remounted-clamped'),x=r.resizeRect.x+r.resizeRect.w/2,y=r.resizeRect.y+r.resizeRect.h/2;
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
   await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
   assert.equal(await stored(),preferred,'click without resize must not store clamped height');
   await send('Emulation.setDeviceMetricsOverride',{width:1100,height:1000,deviceScaleFactor:1,mobile:false});
   await wait(correctLimit);await wait("Math.round(document.querySelector('.ws-dock__body').getBoundingClientRect().height)==="+preferred);
   assert.equal(await stored(),preferred);assert.equal((await snapshot('remounted-restored')).dirty,true);
   await shot('remount-height-restored');
 });
 await test('D06-no-disk-write-request',async()=>{assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);assert.ok(report.requests.some(q=>q.path==='/api/edit'&&q.method==='POST'));assert.equal((await snapshot('final')).dirty,true);});
 exit=report.cases.length===8&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'browser158-dock.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
