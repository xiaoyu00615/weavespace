// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual side dock Shell Demo then disposable legacy Host / Chrome CDP; no Managed or hardware',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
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
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'browser162-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function snapshot(label){
 const s=await ev(`(()=>{const q=s=>document.querySelector(s),rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right}};
 const dock=q('.ws-side-dock'),toggle=q('.ws-side-dock__toggle'),ed=q('.editor__area');
 const tabs=[...document.querySelectorAll('.ws-side-dock [role=tab]')];
 return {nav:q('.nav__item[aria-current=page]')?.id,dock:!!dock,expanded:toggle?.getAttribute('aria-expanded')??null,
 tabs:tabs.map(t=>({id:t.id,controls:t.getAttribute('aria-controls'),label:t.getAttribute('aria-label')||t.textContent,selected:t.getAttribute('aria-selected'),tabIndex:t.tabIndex})),
 selected:tabs.filter(t=>t.getAttribute('aria-selected')==='true').map(t=>t.getAttribute('aria-label')||t.textContent),
 validAria:tabs.every(t=>{const p=document.getElementById(t.getAttribute('aria-controls'));return p&&p.getAttribute('aria-labelledby')===t.id}),
 summary:!!q('.ws-summary-panel'),panelText:q('.ws-summary-panel')?.textContent??null,
 editor:ed?.value??null,dirty:!!q('.statusbar__dirty'),footer:q('.editor__footer')?.innerText??null,mode:q('.toolbar__mode')?.dataset.mode??null,
 groups:[...document.querySelectorAll('.pane[data-group-id]')].map(x=>x.getAttribute('data-group-id')),
 dockRect:rect(dock),mainRect:rect(q('.main')),leftRect:rect(q('.side')),width:innerWidth,scrollWidth:document.documentElement.scrollWidth};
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
 // Baseline readiness is independent of the feature under test.
 await wait("!!document.querySelector('.toolbar__mode')");
 await test('B01-generic-host-and-native-summary',async()=>{
   const before=await snapshot('initial');
   assert.equal(before.dock,true,'expected missing generic side dock on RED');
   assert.equal(before.expanded,'false');assert.equal(before.summary,false);
   await click('.ws-side-dock__toggle');await wait("!!document.querySelector('.ws-summary-panel')");
   const s=await snapshot('expanded');assert.equal(s.expanded,'true');
   assert.deepEqual(s.selected,['窗格概览']);assert.equal(s.tabs.length,1);
   assert.equal(s.validAria,true);assert.match(s.panelText,/可见窗格/);
   const headings=await ev("(()=>{const h=[...document.querySelectorAll('.ws-side-dock h2')];return {all:h.length,visible:h.filter(x=>x.getClientRects().length>0).length,hiddenSettings:h.filter(x=>!x.getClientRects().length&&x.closest('dialog.ws-settings')).length}})()");
   assert.deepEqual(headings,{all:2,visible:1,hiddenSettings:1},'only the plugin heading is visible; closed settings title remains hidden');
   await shot('expanded');
   await click('.ws-side-dock__toggle');await wait("!document.querySelector('.ws-summary-panel')");
 });
 await test('B02-live-dirty-precondition',async()=>{
   assert.equal(process.env.WS_SIDE162_LIVE,'1');
   await click('.toolbar__mode[data-mode="demo"]');
   await wait("!!document.querySelector('.toolbar__popover[aria-label=模式]:not([hidden])')");
   await click('.toolbar__popover[aria-label="模式"] button:first-of-type');
   await wait("document.querySelector('.toolbar__mode')?.dataset.mode==='live' && [...document.querySelectorAll('.tree__name')].some(x=>x.textContent==='dock-fixture.md')");
   assert.equal(await ev("(()=>{const x=[...document.querySelectorAll('.tree__name')].find(x=>x.textContent==='dock-fixture.md');if(!x)return false;x.closest('.tree__row').click();return true})()"),true);
   await wait("!!document.querySelector('.editor__area')");
   assert.match((await snapshot('fixture-open')).editor,/# Dock owned fixture/);
   await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
   await send('Input.insertText',{text:'\nSIDE_DOCK_DIRTY'});
   await wait("document.querySelector('.editor__area')?.value.includes('SIDE_DOCK_DIRTY') && !!document.querySelector('.statusbar__dirty')");
   for(let i=0;i<60&&!report.responses.some(q=>q.path==='/api/edit'&&q.status===200);i++)await delay(100);
   assert.ok(report.responses.some(q=>q.path==='/api/edit'&&q.status===200));
   await wait("document.querySelector('.editor__footer')?.textContent.includes('未保存')");
 });
 const dirty=async()=>{const s=await snapshot('dirty-control');assert.equal(s.dirty,true);assert.match(s.editor,/SIDE_DOCK_DIRTY/);return s;};
 const same=(a,b)=>{assert.equal(b.editor,a.editor);assert.equal(b.dirty,true);assert.deepEqual(b.groups,a.groups);assert.equal(b.footer,a.footer);};
 async function expand(){const s=await snapshot('expand-pre');assert.equal(s.dock,true,'expected generic side dock');if(s.expanded==='false')await click('.ws-side-dock__toggle');await wait("document.querySelector('.ws-side-dock__toggle')?.getAttribute('aria-expanded')==='true'");}
 await test('B03-actual-toggle-and-dirty-continuity',async()=>{
   const before=await dirty();await expand();await wait("!!document.querySelector('.ws-summary-panel')");
   same(before,await snapshot('dirty-expanded'));
   await click('.toolbar__icon[aria-label="辅助面板"]');await wait("!document.querySelector('.ws-summary-panel')");
   assert.equal((await snapshot('toolbar-collapsed')).expanded,'false');
   await expand();same(before,await snapshot('dirty-reexpanded'));
 });
 await test('B04-independent-page-disable-zero-reenable',async()=>{
   const before=await dirty();await expand();
   await click('#workbench-nav-plugins');await wait("!!document.querySelector('[data-plugin-select=\"weavespace.workspace-summary\"]')");await click('[data-plugin-select="weavespace.workspace-summary"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.workspace-summary\"]')");
   assert.equal(await ev("!!document.querySelector('.ws-summary-panel')"),false,'hidden panel business must unmount');
   await click('[data-plugin="weavespace.workspace-summary"]');
   await wait("document.querySelector('[data-plugin=\"weavespace.workspace-summary\"]')?.dataset.active==='false'");
   await click('#workbench-nav-projects');await expand();
   const off=await snapshot('disabled');assert.equal(off.tabs.length,0);assert.equal(off.summary,false);same(before,off);
   assert.ok(await ev("!!document.querySelector('.ws-side-dock__empty')"));
   await click('#workbench-nav-plugins');await wait("!!document.querySelector('[data-plugin-select=\"weavespace.workspace-summary\"]')");await click('[data-plugin-select="weavespace.workspace-summary"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.workspace-summary\"]')");
   await click('[data-plugin="weavespace.workspace-summary"]');
   await wait("document.querySelector('[data-plugin=\"weavespace.workspace-summary\"]')?.dataset.active==='true'");
   await click('#workbench-nav-projects');await expand();await wait("!!document.querySelector('.ws-summary-panel')");
   same(before,await snapshot('reenabled'));
 });
 await test('B05-right-pointer-and-keyboard-resize',async()=>{
   const before=await dirty();await expand();
   const sel='.ws-side-dock__resize[role=separator]';
   const r=await ev("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
   assert.ok(r,'missing right separator');
   const w=(await snapshot('resize-start')).dockRect.w;
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x:r.x,y:r.y,button:'left',buttons:1,clickCount:1});
   await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x-70,y:r.y,button:'left',buttons:1});
   await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:r.x-70,y:r.y,button:'left',buttons:0,clickCount:1});
   await delay(150);const after=await snapshot('dragged');assert.ok(after.dockRect.w>w+20);
   await ev("document.querySelector("+JSON.stringify(sel)+").focus()");
   await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
   await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
   await delay(100);const key=await snapshot('keyboard-resize');assert.ok(key.dockRect.w<after.dockRect.w);
   same(before,key);
 });
 await test('B06-narrow-geometry-and-independent-pages',async()=>{
   const before=await dirty();await expand();
   for(const width of [1180,700]){
     await send('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});await delay(150);
     const s=await snapshot('narrow-'+width);
     assert.ok(s.dockRect.w>36&&s.mainRect.w>0);
     assert.ok(s.mainRect.right<=s.dockRect.x+1&&s.dockRect.right<=width+1);
     assert.ok(s.scrollWidth<=width+1);same(before,s);
   }
   await shot('narrow');await click('#workbench-nav-diagnostics');
   await wait("!!document.querySelector('.workbench-page')");
   assert.equal(await ev("!!document.querySelector('.ws-summary-panel')"),false);
   assert.ok(await ev("document.querySelector('.workbench-page').getBoundingClientRect().width>400"));
   await click('#workbench-nav-projects');await send('Emulation.clearDeviceMetricsOverride');same(before,await snapshot('return'));
 });
 await test('B07-no-disk-save',async()=>{await dirty();assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);assert.ok(report.requests.some(q=>q.path==='/api/edit'&&q.method==='POST'));});
 exit=report.cases.length===7&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'browser162-dock.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
