// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import {verifyRetainedWorkbench} from './helpers/retained-workbench.mjs';
import { writeFileSync, mkdirSync, readFileSync, existsSync, unlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual Shell + managed Multi Host with isolated project roots; test-only picker, no native picker or hardware',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[],dialogs:[]};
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
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'browser166-'+name+'.png'),Buffer.from(r.data,'base64'));}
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
 let holdCopyTree=false, heldCopyTree=[];
 let blockSnapshot=false,allowFixtureReload=false,blockDiagnosticHealth=false,blockTrashList=false,dropTrashRestoreResponse=false,dropTrashRestoreResponseSeen=false;
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
  if(m.method==='Page.javascriptDialogOpening'){
    const accepted=allowFixtureReload&&m.params.type==='beforeunload';
    report.dialogs.push({type:m.params.type,accepted});
    void send('Page.handleJavaScriptDialog',{accept:accepted}).catch(e=>console.error('dialog handling',String(e)));
  }
  if(m.method==='Fetch.requestPaused'){
    const requestId=m.params.requestId;
    const path=new URL(m.params.request.url).pathname;
    const atResponse=typeof m.params.responseStatusCode==='number';
    const drop=dropTrashRestoreResponse&&path==='/api/trash/restore'&&atResponse;
    const block=(blockSnapshot&&path==='/api/workspace/state')||(blockDiagnosticHealth&&path==='/api/health')||(blockTrashList&&path==='/api/trash'&&!atResponse);
    if(holdCopyTree&&path==='/api/tree'&&!atResponse&&new URL(m.params.request.url).searchParams.get('dir')==='copy-dest'){
      heldCopyTree.push(requestId);
    }else if(drop){
      dropTrashRestoreResponseSeen=true;
      void send('Fetch.failRequest',{requestId,errorReason:'Failed'}).catch(e=>console.error('restore response drop',String(e)));
    }else{
      void send(block?'Fetch.failRequest':'Fetch.continueRequest',block?{requestId,errorReason:'Failed'}:{requestId}).catch(e=>console.error('interception',String(e)));
    }
  }
  if(m.method==='Network.requestWillBeSent'){const q=m.params.request;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({id:m.params.requestId,method:q.method,path});}
  if(m.method==='Network.responseReceived'){const q=m.params.response;const path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.responses.push({id:m.params.requestId,path,status:q.status});}
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 const managed=await(await fetch('http://127.0.0.1:5177/api/workspace/state')).json();
 assert.equal(managed.status,'APPLIED');assert.equal(managed.workspaceMode,'multi');assert.equal(managed.projects.length,2);assert.equal(managed.mutating,false);
 const A=managed.workspaceKey;assert.match(A,/^[a-f0-9]{64}$/);
 const foreign=A==='a'.repeat(64)?'b'.repeat(64):'a'.repeat(64);
 const prefix='ws:side-dock:v1:',oldPrefix='ws:workspace:v1:record:',owner='weavespace.workspace-summary:pane-summary';
 const raw=k=>ev("localStorage.getItem("+JSON.stringify(prefix+k)+")");
 const set=(k,v)=>ev("localStorage.setItem("+JSON.stringify(k)+","+JSON.stringify(v)+")");
 const rec=(k,w,c)=>JSON.stringify({version:1,workspaceKey:k,selectedKey:owner,preferredWidth:w,collapsed:c});
 const width=()=>ev("Math.round(document.querySelector('.ws-side-dock').getBoundingClientRect().width)");
 const expanded=()=>ev("document.querySelector('.ws-side-dock__toggle')?.getAttribute('aria-expanded')");
 const live=key=>"window.__wsLifecycle?.()?.mode==='live'&&window.__wsLifecycle?.()?.workspaceKey==="+JSON.stringify(key);
 const waitWidth=w=>wait("Math.round(document.querySelector('.ws-side-dock')?.getBoundingClientRect().width) === "+w);
 const setV1=async(k,collapsed)=>{
   const savedAt=new Date().toISOString();
   const record={version:1,workspaceKey:k,savedAt,ui:{navCollapsed:false,navKey:'projects',treeCollapsed:false,auxCollapsed:collapsed,auxTab:'ai',layout:'single',splitRatio:50,focusedPane:'primary'},activeProjectId:'project-a',expandedByProject:{'project-a':{}},tabs:[],panes:{primary:{tabIndex:null,mode:'editor'},secondary:{tabIndex:null,mode:'preview'}}};
   const bytes=JSON.stringify(record);
   await set(oldPrefix+k,bytes);await set('ws:workspace:v1:last',JSON.stringify({version:1,workspaceKey:k,savedAt}));
   return bytes;
 };
 async function reload(){
   const old=await ev('performance.timeOrigin');
   await send('Page.reload',{ignoreCache:true});
   // Page.reload acknowledges navigation before the old document is necessarily gone.
   // Require a different document and mounted navigation before any interaction.
   await wait("performance.timeOrigin!=="+JSON.stringify(old)+"&&!!document.querySelector('.toolbar__mode')&&!!window.__wsLifecycle&&!!document.querySelector('#workbench-nav-plugins')?.getClientRects().length");
 }

 async function key(k,code){await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k,windowsVirtualKeyCode:code});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k,windowsVirtualKeyCode:code});}
 async function clickText(selector,substring){
   assert.equal(await ev("(()=>{const e=[...document.querySelectorAll("+JSON.stringify(selector)+")].find(e=>e.textContent.includes("+JSON.stringify(substring)+")&&!e.disabled);if(!e)return false;e.click();return true})()"),true);
 }
 await wait("!!document.querySelector('.toolbar__mode')");
 await test('IMG01-quick-image-preview-and-plugin-reload-preferences',async()=>{
   const id='weavespace.image-viewer';
   const image=()=>ev("(()=>{const f=new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW9sAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],'fixture.png',{type:'image/png'});const d=new DataTransfer();d.items.add(f);const i=document.querySelector('.quick__input');if(!i)return false;i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
   const plugin=async()=>{await click('#workbench-nav-plugins');await wait("!!document.querySelector('[data-plugin-select=\""+id+"\"]')");await click('[data-plugin-select="'+id+'"]');await wait("!!document.querySelector('[data-plugin=\""+id+"\"]')");};
   const active=()=>ev("document.querySelector('[data-plugin=\""+id+"\"]')?.dataset.active");
   await wait("!!document.querySelector('.quick__input')");
   const count=report.requests.length;
   assert.equal(await image(),true);
   await wait("document.querySelector('.ws-image-viewer img')?.naturalWidth===1");
   assert.equal(report.requests.length,count,'Quick File image preview must not call Host');
   await shot('quick-image');
   await ev('globalThis.__p06aQuickImage=document.querySelector(".ws-image-viewer img");true');
   const quickBefore=await ev("(()=>{const e=document.querySelector('.ws-image-viewer img');return {width:e.naturalWidth,height:e.naturalHeight,src:e.getAttribute('src')}})()");
   const quickRequests=report.requests.length;
   await click('#workbench-nav-diagnostics');await wait("!!document.querySelector('[data-primary-page=\"plugin:weavespace.diagnostics-page:diagnostics\"]')&&document.querySelector('.project-workspace').hidden");
   await click('#workbench-nav-projects');await wait("!document.querySelector('.project-workspace').hidden&&document.querySelector('.ws-image-viewer img')?.naturalWidth===1");
   assert.deepEqual(await ev("(()=>{const e=document.querySelector('.ws-image-viewer img');return {width:e.naturalWidth,height:e.naturalHeight,src:e.getAttribute('src')}})()"),quickBefore);
   assert.equal(report.requests.length,quickRequests,'Demo diagnostic overview and Quick File roundtrip must not call Host');
   assert.equal(await ev('globalThis.__p06aQuickImage===document.querySelector(".ws-image-viewer img")'),true,'P06A preserves the actual Quick File image node');
   await ev('delete globalThis.__p06aQuickImage;true');
   console.log('P05A-09 Quick File survives diagnostic navigation without Host requests PASS');
   await plugin();assert.equal(await active(),'true');
   await click('[data-plugin="'+id+'"]');await wait("document.querySelector('[data-plugin=\""+id+"\"]')?.dataset.active==='false'");
   await click('#workbench-nav-projects');
   await wait("!!document.querySelector('.quick-preview .preview__error')");
   assert.equal(await ev("!!document.querySelector('.ws-image-viewer img')"),false);
   await reload();await plugin();assert.equal(await active(),'false');
   await click('[data-plugin="'+id+'"]');await wait("document.querySelector('[data-plugin=\""+id+"\"]')?.dataset.active==='true'");
   await reload();await plugin();assert.equal(await active(),'true');
   await click('#workbench-nav-projects');assert.equal(await image(),true);
   await wait("document.querySelector('.ws-image-viewer img')?.naturalWidth===1");
   await click('.quick-preview__header button:last-child');await wait("!document.querySelector('.quick-preview')");
 });
 await test('M01-demo-no-persistence',async()=>{
   await click('.ws-side-dock__toggle');await wait("!!document.querySelector('.ws-summary-panel')");
   await ev("document.querySelector('.ws-side-dock__resize').focus()");await key('ArrowLeft',37);
   assert.equal(await ev("Object.keys(localStorage).filter(k=>k.startsWith('ws:side-dock:v1:')).length"),0);
 });
 const aInitial=rec(A,430,false),fInitial=rec(foreign,610,true);
 let foreignV1;
 await test('M02-mismatched-V1-boot-only-exact-side-record',async()=>{
   // Navigate from Demo with seeded, legal but foreign V1. The actual Host owns A.
   await set(prefix+A,aInitial);await set(prefix+foreign,fInitial);foreignV1=await setV1(foreign,true);
   await reload();await wait(live(A));await waitWidth(430);await wait("!!document.querySelector('.ws-summary-panel')");
   await delay(600);
   assert.equal(await raw(A),aInitial);assert.equal(await raw(foreign),fInitial);
   assert.equal(await ev("localStorage.getItem("+JSON.stringify(oldPrefix+foreign)+")"),foreignV1);
   assert.ok(report.responses.some(q=>q.path==='/api/workspace/state'&&q.status===200));
   await shot('verified-A');
 });
 let savedA;
 await test('M03-explicit-width-collapse-select-and-reload',async()=>{
   await waitWidth(430);
   await ev("document.querySelector('.ws-side-dock__resize').focus()");await key('ArrowLeft',37);
   await waitWidth(440);await wait("JSON.parse(localStorage.getItem("+JSON.stringify(prefix+A)+"))?.preferredWidth===440");
   await click('.toolbar__icon[aria-label="辅助面板"]');await wait("document.querySelector('.ws-side-dock__toggle')?.getAttribute('aria-expanded')==='false'");
   assert.equal(JSON.parse(await raw(A)).collapsed,true);
   await click('.ws-side-dock [role=tab][aria-label="窗格概览"]');await waitWidth(440);
   savedA=await raw(A);assert.deepEqual(JSON.parse(savedA),JSON.parse(rec(A,440,false)));
   await delay(600);await reload();await wait(live(A));await waitWidth(440);
   assert.equal(await raw(A),savedA);
 });
 let B;
 await test('M04-real-add-project-with-verification-denied-no-cross-write',async()=>{
   assert.ok(savedA,'M03 required');blockSnapshot=true;
   await send('Fetch.enable',{patterns:[{urlPattern:'*api/workspace/state*',requestStage:'Request'}]});
   await click('.tree__add');await wait("!!document.querySelector('[data-add-project]')");
   await clickText('[data-add-project] button','继续选择文件夹');
   for(let i=0;i<100;i++){if(await ev("document.querySelector('[data-add-project]')?.getAttribute('data-add-project')==='done'"))break;await delay(200);}
   assert.equal(await ev("document.querySelector('[data-add-project]')?.getAttribute('data-add-project')"),'done');
   await clickText('[data-add-project] button','好的');
   const after=await(await fetch('http://127.0.0.1:5177/api/workspace/state')).json();
   assert.equal(after.projects.length,3);B=after.workspaceKey;assert.notEqual(B,A);await wait(live(B));
   await delay(600);
   if(await expanded()==='false')await click('.ws-side-dock__toggle');
   await wait("!!document.querySelector('.ws-side-dock__resize')");
   await ev("document.querySelector('.ws-side-dock__resize').focus()");await key('ArrowLeft',37);
   assert.equal(await raw(B),null,'unverified workspace must not persist');
   assert.equal(await raw(A),savedA);assert.equal(await raw(foreign),fInitial);
   blockSnapshot=false;await send('Fetch.disable');
 });
 await test('M05-new-verified-workspace-hydrates-its-own-layout',async()=>{
   assert.ok(B,'M04 required');blockSnapshot=false;await send('Fetch.disable');
   const bInitial=rec(B,380,false);await set(prefix+B,bInitial);await setV1(B,true);
   await reload();await wait(live(B));await waitWidth(380);await delay(600);
   assert.equal(await raw(B),bInitial);assert.equal(await raw(A),savedA);assert.equal(await raw(foreign),fInitial);
   await shot('verified-B');
 });
 await test('IMG02-project-images-use-readonly-host-and-disable-blocks-read',async()=>{
   await wait(live(B));
   const id='weavespace.image-viewer';
   const count=path=>report.requests.filter(q=>q.path===path).length;
   const before={open:count('/api/open'),edit:count('/api/edit'),save:count('/api/save'),preview:count('/api/readonly-preview')};
   const activate=async(name)=>{
     const found=await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==="+JSON.stringify(name)+");if(!n)return false;n.closest('.tree__row').click();return true})()");
     assert.equal(found,true,name+' visible');
   };
   for(const [name,w] of [['fixture.png',1],['fixture.jpg',2],['fixture.webp',2]]){
     await activate(name);
     await wait("document.querySelector('.project-readonly-preview .quick-preview__name')?.textContent==="+JSON.stringify(name)+"&&document.querySelector('.project-readonly-preview img')?.naturalWidth==="+w);
     assert.equal(await ev("!!document.querySelector('.editor__area')"),false);
     assert.equal(await ev("!!document.querySelector('.toolbar__save')"),false);
   }
   assert.equal(count('/api/readonly-preview'),before.preview+3);
   await shot('project-image-webp');
   await activate('invalid.png');
   await wait("!!document.querySelector('.project-readonly-preview [role=alert]')");
   assert.equal(await ev("!!document.querySelector('.project-readonly-preview img')"),false);
   assert.equal(count('/api/readonly-preview'),before.preview+4);
   await click('#workbench-nav-plugins');
   await wait("!!document.querySelector('[data-plugin-select=\""+id+"\"]')");
   await click('[data-plugin-select="'+id+'"]');
   await click('[data-plugin="'+id+'"]');
   await wait("document.querySelector('[data-plugin=\""+id+"\"]')?.dataset.active==='false'");
   await click('#workbench-nav-projects');
   await wait("!document.querySelector('.project-readonly-preview')");
   await activate('fixture.png');await delay(400);
   assert.equal(count('/api/readonly-preview'),before.preview+4,'disabled plugin must not read project image');
   await click('#workbench-nav-plugins');await click('[data-plugin-select="'+id+'"]');await click('[data-plugin="'+id+'"]');
   await wait("document.querySelector('[data-plugin=\""+id+"\"]')?.dataset.active==='true'");
   await click('#workbench-nav-projects');
   await activate('fixture.png');await wait("document.querySelector('.project-readonly-preview img')?.naturalWidth===1");
   await click('.project-readonly-preview header button[aria-label="返回文档"]');await wait("!document.querySelector('.project-readonly-preview')");
   assert.equal(count('/api/open'),before.open);assert.equal(count('/api/edit'),before.edit);assert.equal(count('/api/save'),before.save);
 });
 await test('M05b-fallback-text-dirty-blocks-plugin-deactivation',async()=>{
   await wait(live(B));
   assert.equal(await ev("document.querySelectorAll('.tree__dot--dirty').length"),0,'no earlier dirty project file may satisfy the stop guard');
   assert.equal(await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='fallback.yaml');if(!n)return false;n.closest('.tree__row').click();return true})()"),true);
   await wait("document.querySelector('.editor__area')?.value==="+JSON.stringify('{"fixture":true}\n'));
   await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
   // JSON now has an exact owner. YAML remains a true plaintext fallback.
   await wait("!!document.querySelector('.ws-doc-tools [data-doc-menu=\"@help\"]')");
   assert.deepEqual(await ev("[...document.querySelectorAll('.ws-doc-tools [data-doc-menu]')].map(e=>e.dataset.docMenu)"),['@help'],'unknown extension has Help only, never exact-format tools');
   const count=path=>report.requests.filter(q=>q.path===path).length;
   const helpBefore={edit:count('/api/edit'),save:count('/api/save')};
   // Use an actual CDP pointer gesture rather than HTMLElement.click(), which
   // does not perform the browser's normal focus/blur handling.
   const helpState=()=>ev(`(()=>{const b=document.querySelector('.ws-doc-tools [data-doc-menu="@help"]'),d=document.querySelector('dialog.ws-doc-help'),a=document.activeElement;return {expanded:b?.getAttribute('aria-expanded')??null,dialog:!!d,open:!!d?.open,entries:d?.querySelectorAll('.ws-doc-help__entry').length??0,activeTag:a?.tagName??null,activeHelp:a===b,activeInDialog:!!d?.contains(a),otherModal:!!document.querySelector('dialog[open]:not(.ws-doc-help)'),focused:document.hasFocus()}})()`);
   const beforeHelp=await helpState();
   assert.equal(beforeHelp.expanded,'false');assert.equal(beforeHelp.open,false);
   const hit=await ev(`(()=>{const b=document.querySelector('.ws-doc-tools [data-doc-menu="@help"]');if(!b)return null;b.scrollIntoView({block:'nearest',inline:'nearest'});const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,hit:b.contains(document.elementFromPoint(x,y)),visible:r.width>0&&r.height>0,disabled:b.disabled}})()`);
   report.fallbackHelp={before:beforeHelp,hit};
   try{
    assert.ok(hit?.visible&&hit.hit&&!hit.disabled,'actual pointer must hit the enabled fallback Help trigger');
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:hit.x,y:hit.y});
    await send('Input.dispatchMouseEvent',{type:'mousePressed',x:hit.x,y:hit.y,button:'left',buttons:1,clickCount:1});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:hit.x,y:hit.y,button:'left',buttons:0,clickCount:1});
    await wait("!!document.querySelector('dialog.ws-doc-help[open] .ws-doc-help__entry')");
    report.fallbackHelp.after=await helpState();
    assert.equal(report.fallbackHelp.after.expanded,'true');
    assert.equal(report.fallbackHelp.after.activeInDialog,true,'native modal must own focus');
    console.log('M05b Help pointer evidence',JSON.stringify(report.fallbackHelp));
   }catch(e){
    report.fallbackHelp.after=await helpState();
    console.error('M05b Help pointer evidence',JSON.stringify(report.fallbackHelp));
    await shot('fallback-help-failed');
    throw e;
   }
   assert.equal(await ev("document.querySelectorAll('.ws-doc-help__action').length"),0,'fallback help must not expose edit actions');
   await click('.ws-doc-help button[aria-label="关闭文档帮助"]');
   await wait("!document.querySelector('dialog.ws-doc-help[open]')");
   assert.equal(count('/api/edit'),helpBefore.edit,'help must not edit');assert.equal(count('/api/save'),helpBefore.save,'help must not save');
   await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
   const editCount=report.responses.filter(q=>q.path==='/api/edit'&&q.status===200).length;
   await send('Input.insertText',{text:'FALLBACK_DIRTY'});
   await wait("document.querySelector('.editor__area')?.value.endsWith('FALLBACK_DIRTY')&&!!document.querySelector('.statusbar__dirty')");
   for(let i=0;i<60&&report.responses.filter(q=>q.path==='/api/edit'&&q.status===200).length<=editCount;i++)await delay(100);
   assert.ok(report.responses.filter(q=>q.path==='/api/edit'&&q.status===200).length>editCount,'real Host edit must be acknowledged');
   assert.deepEqual(await ev("[...document.querySelectorAll('.tree__dot--dirty')].map(e=>e.closest('.tree__row')?.querySelector('.tree__name')?.textContent.trim())"),['fallback.yaml'],'only fallback YAML is dirty');
   const before=await snapshot('fallback-dirty');
   const navigationCounts={edit:count('/api/edit'),save:count('/api/save')};
   await ev('globalThis.__p02DirtyWorkspace=document.querySelector(".project-workspace");true');
   const nativeNav=async selector=>{
     const hit=await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;e.scrollIntoView({block:'nearest',inline:'nearest'});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,hit:e.contains(document.elementFromPoint(x,y)),visible:r.width>0&&r.height>0}})()`);
     assert.ok(hit?.hit&&hit.visible,'P02 actual pointer target '+selector);
     await send('Input.dispatchMouseEvent',{type:'mousePressed',x:hit.x,y:hit.y,button:'left',buttons:1,clickCount:1});
     await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:hit.x,y:hit.y,button:'left',buttons:0,clickCount:1});
   };
   // P03-07: changing only rail preferences must never touch the real dirty Host document.
   const navBefore=await snapshot('p03-host-dirty-before');
   await click('#workbench-navigation-settings');
   await wait("!!document.querySelector('.ws-navigation-settings[open]')");
   await click('[data-navigation-visible="trash"]');
   await click('[data-navigation-move-group="diagnostics"]');
   await click('.ws-navigation-settings__save');
   await wait("!document.querySelector('.ws-navigation-settings[open]')");
   assert.equal(await ev("!!document.querySelector('#workbench-nav-trash')"),false,'P03 saved hidden core page stays off the rail');
   assert.equal(await ev("!!document.querySelector('#shell-navigation-bottom-items #workbench-nav-diagnostics')"),true,'P03 saved group move is applied');
   assert.ok(await ev("localStorage.getItem('ws:preferences:v1:primary-navigation')"),'P03 preference is persisted locally');
   const navChanged=await snapshot('p03-host-dirty-after-save');
   assert.equal(navChanged.editor,navBefore.editor,'navigation preference save preserves the actual dirty editor bytes');
   assert.equal(navChanged.dirty,true,'navigation preference save preserves dirty state');
   assert.deepEqual(navChanged.groups,navBefore.groups,'navigation preference save preserves pane groups');
   assert.equal(await ev('globalThis.__p02DirtyWorkspace===document.querySelector(".project-workspace")'),true,'navigation settings must not remount the real project workspace');
   assert.equal(count('/api/edit'),navigationCounts.edit,'navigation preference save must not send Host edit');
   assert.equal(count('/api/save'),navigationCounts.save,'navigation preference save must not send Host save');
   await click('#workbench-navigation-settings');
   await wait("!!document.querySelector('.ws-navigation-settings[open]')");
   await click('.ws-navigation-settings__reset');
   await click('.ws-navigation-settings__save');
   await wait("!document.querySelector('.ws-navigation-settings[open]')");
   assert.equal(await ev("!!document.querySelector('#workbench-nav-trash')"),true,'P03 restore defaults restores trash');
   assert.equal(await ev("!!document.querySelector('#shell-navigation-items #workbench-nav-diagnostics')"),true,'P03 restore defaults restores top diagnostics');
   const navRestored=await snapshot('p03-host-dirty-after-reset');
   assert.equal(navRestored.editor,navBefore.editor);
   assert.equal(navRestored.dirty,true);
   assert.deepEqual(navRestored.groups,navBefore.groups);
   assert.equal(count('/api/edit'),navigationCounts.edit,'P03 reset must not send Host edit');
   assert.equal(count('/api/save'),navigationCounts.save,'P03 reset must not send Host save');
   console.log('P03-07 actual Host dirty workspace preserved across navigation preference save/reset, zero edit/save PASS');
   await nativeNav('[data-primary-nav="plugin:weavespace.profile:profile"]');
   await wait("!!document.querySelector('[data-primary-page=\"plugin:weavespace.profile:profile\"]')&&document.querySelector('.project-workspace').hidden");
   assert.equal(await ev('globalThis.__p02DirtyWorkspace===document.querySelector(".project-workspace")'),true);
   await nativeNav('.workbench-page__back');
   await wait("!document.querySelector('.project-workspace').hidden&&document.querySelector('.editor__area')?.value.endsWith('FALLBACK_DIRTY')");
   const returned=await snapshot('p02-dirty-page-return');
   assert.equal(returned.editor,before.editor);assert.equal(returned.dirty,true);assert.deepEqual(returned.groups,before.groups);
   assert.equal(await ev('globalThis.__p02DirtyWorkspace===document.querySelector(".project-workspace")'),true);
   assert.equal(await ev('document.activeElement?.id'),'workbench-nav-projects');
   assert.equal(count('/api/edit'),navigationCounts.edit);assert.equal(count('/api/save'),navigationCounts.save);
   console.log('P02-08 actual Host dirty workspace preserved across Profile navigation, zero edit/save PASS');
   // P05A-09: the migrated diagnostics page and its actual plugin toggle must preserve the same dirty document.
   const diagOwner='weavespace.diagnostics-page',diagToggle='[data-plugin="'+diagOwner+'"]';
   const diagPage='[data-primary-page="plugin:'+diagOwner+':diagnostics"]';
   const fixtureRoot=realpathSync.native(join(process.env.WS_CI_OWNED_TEMP,'side166-managed','project-a'));
   const expectedRoot=join(realpathSync.native(process.env.WS_CI_OWNED_TEMP),'side166-managed','project-a');
   assert.equal(fixtureRoot.toLowerCase(),expectedRoot.toLowerCase());
   const fixtureFile=join(fixtureRoot,'fallback.yaml'),fileBefore=readFileSync(fixtureFile);
   await nativeNav('#workbench-nav-diagnostics');
   await wait("!!document.querySelector("+JSON.stringify(diagPage)+")&&document.querySelector('.project-workspace').hidden");
   await nativeNav('#workbench-nav-plugins');await wait("!!document.querySelector('[data-plugin-select=\"weavespace.diagnostics-page\"]')");
   await nativeNav('[data-plugin-select="'+diagOwner+'"]');await wait("document.querySelector("+JSON.stringify(diagToggle)+")?.dataset.active==='true'");
   await nativeNav(diagToggle);await wait("document.querySelector("+JSON.stringify(diagToggle)+")?.dataset.active==='false'&&!document.querySelector('#workbench-nav-diagnostics')");
   await nativeNav('#workbench-nav-projects');await wait("!document.querySelector('.project-workspace').hidden&&document.querySelector('.editor__area')?.value.endsWith('FALLBACK_DIRTY')");
   const diagReturned=await snapshot('p05a-dirty-return');assert.equal(diagReturned.editor,before.editor);assert.equal(diagReturned.dirty,true);assert.deepEqual(diagReturned.groups,before.groups);
   assert.equal(await ev('globalThis.__p02DirtyWorkspace===document.querySelector(".project-workspace")'),true);
   await nativeNav('#workbench-nav-plugins');await nativeNav('[data-plugin-select="'+diagOwner+'"]');await nativeNav(diagToggle);
   await wait("document.querySelector("+JSON.stringify(diagToggle)+")?.dataset.active==='true'&&!!document.querySelector('#workbench-nav-diagnostics')");
   await nativeNav('#workbench-nav-projects');await wait("!document.querySelector('.project-workspace').hidden&&document.querySelector('.editor__area')?.value.endsWith('FALLBACK_DIRTY')");
   const diagRestored=await snapshot('p05a-dirty-reenabled');assert.equal(diagRestored.editor,before.editor);assert.equal(diagRestored.dirty,true);assert.deepEqual(diagRestored.groups,before.groups);
   assert.equal(await ev('globalThis.__p02DirtyWorkspace===document.querySelector(".project-workspace")'),true);
   assert.equal(count('/api/edit'),navigationCounts.edit);assert.equal(count('/api/save'),navigationCounts.save);
   assert.deepEqual(readFileSync(fixtureFile),fileBefore);
   console.log('P05A-09 real Host dirty document, diagnostic navigation/disable/enable, unchanged file bytes, zero edit/save PASS');
   const pref=()=>ev("JSON.parse(localStorage.getItem('ws:preferences:v1:plugins')||'{}').overrides?.['weavespace.plaintext']??null");
   const previous=await pref();
   await click('#workbench-nav-plugins');
   await wait("!!document.querySelector('[data-plugin-select=\"weavespace.plaintext\"]')");
   await click('[data-plugin-select="weavespace.plaintext"]');
   await wait("document.querySelector('[data-plugin=\"weavespace.plaintext\"]')?.dataset.active==='true'");
   await click('[data-plugin="weavespace.plaintext"]');
   await wait("document.querySelector('.plugin-manager__notice')?.textContent.includes('拒绝卸载')");
   assert.equal(await ev("document.querySelector('[data-plugin=\"weavespace.plaintext\"]')?.dataset.active"),'true');
   assert.equal(await pref(),previous,'rejected stop must restore preference');
   await shot('fallback-stop-blocked');
   await click('#workbench-nav-projects');
   await wait("document.querySelector('.editor__area')?.value.endsWith('FALLBACK_DIRTY')");
   const after=await snapshot('fallback-preserved');
   assert.equal(after.editor,before.editor);assert.equal(after.dirty,true);
   assert.deepEqual(after.groups,before.groups);
   assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);
 });
 await test('P06A-retained-workbench-real-dirty-editor-and-protected-catalog',()=>verifyRetainedWorkbench({ev,wait,click,send,shot,report}));
 await test('M06-dirty-document-layout-operations-no-save',async()=>{
   assert.ok(B,'M04 required');await wait(live(B));
   assert.equal(await ev("(()=>{const e=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent==='README.md');if(!e)return false;e.closest('.tree__row').click();return true})()"),true);
   await wait("document.querySelector('.editor__area')?.value==='# A / README\\n'");
   const editCount=report.responses.filter(q=>q.path==='/api/edit'&&q.status===200).length;
   await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
   await send('Input.insertText',{text:'\nSIDE_MULTI_DIRTY'});
   await wait("document.querySelector('.editor__area')?.value.includes('SIDE_MULTI_DIRTY')&&!!document.querySelector('.statusbar__dirty')");
   for(let i=0;i<60&&report.responses.filter(q=>q.path==='/api/edit'&&q.status===200).length<=editCount;i++)await delay(100);
   assert.ok(report.responses.filter(q=>q.path==='/api/edit'&&q.status===200).length>editCount);
   const before=await snapshot('dirty');
   await click('.ws-side-dock__toggle');await click('.ws-side-dock__toggle');
   const after=await snapshot('dirty-after');assert.equal(after.editor,before.editor);assert.equal(after.dirty,true);assert.deepEqual(after.groups,before.groups);
   assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);
   assert.equal(await raw(A),savedA);assert.equal(await raw(foreign),fInitial);
 });
 await test('M07-file-double-click-opens-and-F2-still-renames',async()=>{
   await wait(live(B));
   // The file is not yet open: focus its row and prove F2 remains the explicit rename path.
   const focused=await ev(`(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='notes.md');if(!n)return false;n.closest('.tree__row')?.focus();return document.activeElement===n.closest('.tree__row')})()`);
   assert.equal(focused,true,'notes.md row must be focusable');
   await key('F2',113);
   await wait("!!document.querySelector('.tree__create-input[aria-label=\"新名称\"]')");
   await key('Escape',27);
   await wait("!document.querySelector('.tree__create-input[aria-label=\"新名称\"]')");
   // Now dispatch a real two-click sequence at the filename span (click.detail 1 then 2).
   const point=await ev(`(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='notes.md');if(!n)return null;const r=n.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
   assert.ok(point,'notes.md must be visible in the active project tree');
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',buttons:1,clickCount:1});
   await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',buttons:0,clickCount:1});
   await delay(70);
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',buttons:1,clickCount:2});
   await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',buttons:0,clickCount:2});
   await wait("document.querySelector('.editor__area')?.value==='# A / notes\\n'");
   assert.equal(await ev("!!document.querySelector('.tree__create-input[aria-label=\"新名称\"]')"),false,'double click must open, not enter rename');
   await shot('double-click-open');
 });
 await test('REN01-full-name-edits-without-viewer-restriction',async()=>{
   await wait(live(B));
   const names=()=>ev("Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim())");
   const select='input.tree__create-input[aria-label="新名称"]';
   const begin=async name=>{
     const ok=await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==="+JSON.stringify(name)+");if(!n)return false;const row=n.closest('.tree__row');row.focus();return document.activeElement===row})()");
     assert.equal(ok,true);await key('F2',113);
     await wait("document.querySelector("+JSON.stringify(select)+")?.value==="+JSON.stringify(name));
     await click('[aria-label="选择完整文件名"]');
     assert.equal(await ev("(()=>{const n=document.querySelector("+JSON.stringify(select)+");return n.selectionStart===0&&n.selectionEnd===n.value.length})()"),true);
   };
   let source='rename-source.custom';
   for(const target of ['rename-source.psd','rename-source','rename-source.custom']){
     await begin(source);
     await send('Input.insertText',{text:target});
     await wait("document.querySelector("+JSON.stringify(select)+")?.value==="+JSON.stringify(target));
     await key('Enter',13);
     await wait("!document.querySelector("+JSON.stringify(select)+")");
     await wait("Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim()).includes("+JSON.stringify(target)+")");
     assert.ok(!(await names()).includes(source));
     source=target;
   }
   await begin(source);await send('Input.insertText',{text:'CON.png'});await key('Enter',13);
   await wait("document.querySelector("+JSON.stringify(select)+")?.getAttribute('aria-invalid')==='true'");
   await key('Escape',27);await wait("!document.querySelector("+JSON.stringify(select)+")");
   assert.ok((await names()).includes(source));
   await shot('rename-full-name');
 });
 await test('MV01-MV04-nested-paginated-move-explicit-target-and-cancel',async()=>{
   await wait(live(B));
   const moveCount=()=>report.requests.filter(q=>q.path==='/api/files/move').length;
   const before=moveCount();
   const rowPresent=name=>"Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim()).includes("+JSON.stringify(name)+")";
   const open=async()=>{
     await wait(rowPresent('move-source.bin'));
     const ok=await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='move-source.bin');if(!n)return false;const row=n.closest('.tree__row');const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+5,clientY:r.y+5,button:2}));return true})()");
     assert.equal(ok,true);
     await wait("!!document.querySelector('[data-command=move]')");
     await click('[data-command=move]');
     await wait("!!document.querySelector('.move__dialog')");
     assert.equal(await ev("document.querySelector('.move__dialog .modal__actions button:last-child').disabled"),true,'no default destination');
   };
   const dest='[data-move-dir="move-dest"]';
   await open();
   assert.equal(await ev(rowPresent('zz-target')),false,'deep target must not already be visible in main tree');
   await wait("!!document.querySelector("+JSON.stringify(dest)+")");
   assert.equal(await ev("(()=>{const n=document.querySelector("+JSON.stringify(dest)+");n.focus();return document.activeElement===n})()"),true);
   await key('Enter',13);
   await wait("document.querySelector('.move__browser-path')?.textContent==='move-dest'");
   await wait("Array.from(document.querySelectorAll('.move__folders button')).some(e=>e.textContent.includes('加载更多'))");
   assert.equal(await ev("!!document.querySelector('[data-move-dir=\"move-dest/zz-target\"]')"),false,'target is beyond the first page');
   await clickText('.move__folders button','加载更多');
   await wait("!!document.querySelector('[data-move-dir=\"move-dest/zz-target\"]')");
   await click('[data-move-dir="move-dest/zz-target"]');
   await wait("document.querySelector('.move__browser-path')?.textContent==='move-dest/zz-target'");
   await click('[data-move-choose="move-dest/zz-target"]');
   await wait("document.querySelector('#move-target-select')?.value==='move-dest/zz-target'");
   assert.equal(moveCount(),before,'browse, paging and explicit select never move');
   await key('Escape',27);
   await wait("!document.querySelector('.move__dialog')");
   assert.equal(moveCount(),before,'cancel never moves');
   await open();
   await click(dest);
   await wait("!!document.querySelector('[data-move-dir=\"move-dest/zz-target\"]')");
   await click('[data-move-dir="move-dest/zz-target"]');
   await click('[data-move-choose="move-dest/zz-target"]');
   await wait("document.querySelector('#move-target-select')?.value==='move-dest/zz-target'");
   await shot('move-picker-nested-target');
   await click('.move__dialog .modal__actions button:last-child');
   await wait("!document.querySelector('.move__dialog')");
   assert.equal(moveCount(),before+1,'exactly one real move request');
   assert.equal(report.responses.filter(q=>q.path==='/api/files/move'&&q.status===200).length,1,'one accepted move response');
   // Applied structure refresh expands destination ancestors; the same basename should
   // now exist exactly once under the destination, not disappear from the whole tree.
   const movedPath = `(()=>{const names=[...document.querySelectorAll('.tree__name')].filter(e=>e.textContent.trim()==='move-source.bin');if(names.length!==1)return false;const item=names[0].closest('li.tree__item');const parent=item?.parentElement?.closest('li.tree__item');const grand=parent?.parentElement?.closest('li.tree__item');const name=e=>e?.querySelector(':scope > .tree__row-wrap .tree__name')?.textContent.trim();return name(parent)==='zz-target'&&name(grand)==='move-dest'})()`;
   await wait(movedPath);
   await shot('move-picker-applied-path');
 });
 await test('CL05-cut-paste-menu-keyboard-cancel-and-real-bytes',async()=>{
   await wait(live(B));
   const count=()=>report.requests.filter(q=>q.path==='/api/files/move').length;
   const before=count();
   const withRow=(name,body)=>ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==="+JSON.stringify(name)+");if(!n)return false;const row=n.closest('.tree__row');"+body+"})()");
   const menu=async name=>{
     assert.equal(await withRow(name,"const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+5,clientY:r.y+5,button:2}));return true"),true);
   };
   const focus=async name=>assert.equal(await withRow(name,"row.focus();return document.activeElement===row"),true);
   const chord=async(k,code)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:'Key'+k.toUpperCase(),modifiers:2,windowsVirtualKeyCode:code});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:'Key'+k.toUpperCase(),modifiers:2,windowsVirtualKeyCode:code});};
   await menu('cut-source.bin');
   await wait("!!document.querySelector('[data-command=cut]')");
   await click('[data-command=cut]');
   assert.equal(count(),before,'cut only records the intent');
   await menu('cut-dest');
   await wait("!!document.querySelector('[data-command=paste]')");
   await click('[data-command=paste]');
   await wait("document.querySelector('.move__dialog .modal__title')?.textContent==='确认剪切粘贴'");
   assert.equal(await ev("document.querySelector('#move-target-select')?.value"),'cut-dest');
   await key('Escape',27);
   await wait("!document.querySelector('.move__dialog')");
   assert.equal(count(),before,'cancel keeps bytes and clipboard');
   // Retake the same source using the tree-scoped Ctrl+X, then paste with Ctrl+V.
   await focus('cut-source.bin');await chord('x',88);
   await focus('cut-dest');await chord('v',86);
   await wait("document.querySelector('.move__dialog .modal__title')?.textContent==='确认剪切粘贴'");
   assert.equal(await ev("document.querySelector('#move-target-select')?.value"),'cut-dest');
   assert.equal(count(),before,'paste confirmation is still read-only');
   await shot('cut-paste-confirm');
   await click('.move__dialog .modal__actions button:last-child');
   await wait("!document.querySelector('.move__dialog')");
   assert.equal(count(),before+1,'exactly one real move');
   await wait(`(()=>{const names=[...document.querySelectorAll('.tree__name')].filter(e=>e.textContent.trim()==='cut-source.bin');if(names.length!==1)return false;return names[0].closest('li.tree__item')?.parentElement?.closest('li.tree__item')?.querySelector(':scope > .tree__row-wrap .tree__name')?.textContent==='cut-dest'})()`);
   await focus('cut-dest');await chord('v',86);
   assert.equal(await ev("!!document.querySelector('.move__dialog')"),false,'successful cut consumes clipboard');
   assert.equal(count(),before+1,'no replay');
   await shot('cut-paste-applied');
 });
 await test('CP10-copy-menu-keyboard-sibling-name-collision-and-retained-source',async()=>{
   await wait(live(B));
   const count=()=>report.requests.filter(q=>q.path==='/api/files/copy').length;
   const moves=report.requests.filter(q=>q.path==='/api/files/move').length;
   const before=count();
   const withRow=(name,body)=>ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==="+JSON.stringify(name)+"&&("+JSON.stringify(name)+"!=='copy-source.bin'||e.closest('li.tree__item')?.parentElement?.closest('li.tree__item')?.querySelector(':scope > .tree__row-wrap .tree__name')?.textContent!=='copy-dest'));if(!n)return false;const row=n.closest('.tree__row');"+body+"})()");
   const menu=async name=>{
     assert.equal(await withRow(name,"const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+5,clientY:r.y+5,button:2}));return true"),true);
   };
   const focus=async name=>assert.equal(await withRow(name,"row.focus();return document.activeElement===row"),true);
   const chord=async(k,code)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:'Key'+k.toUpperCase(),modifiers:2,windowsVirtualKeyCode:code});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:'Key'+k.toUpperCase(),modifiers:2,windowsVirtualKeyCode:code});};
   const openTitle="document.querySelector('.move__dialog .modal__title')?.textContent==='确认复制粘贴'";
   await menu('copy-source.bin');
   await wait("!!document.querySelector('[data-command=copy]')");
   await click('[data-command=copy]');
   await menu('copy-dest');await click('[data-command=paste]');
   await wait(openTitle);
   assert.equal(await ev("document.querySelector('#move-target-select')?.value"),'copy-dest');
   assert.equal(await ev("document.querySelector('#copy-target-name')?.value"),'copy-source.bin');
   await key('Escape',27);await wait("!document.querySelector('.move__dialog')");
   assert.equal(count(),before,'copy/cancel never writes');
   await focus('copy-source.bin');await chord('c',67);
   await focus('copy-dest');await chord('v',86);
   await wait(openTitle);
   await shot('copy-confirm');
   await send('Fetch.enable',{patterns:[{urlPattern:'*/api/tree*',requestStage:'Request'}]});
   holdCopyTree=true;
   try {
     await click('.move__dialog .modal__actions button:last-child');
     await wait("!document.querySelector('.move__dialog')");
     for(let i=0;i<60&&!heldCopyTree.length;i++)await delay(100);
     assert.ok(heldCopyTree.length,'CP10 refresh gate must intercept target tree');
     assert.equal(count(),before+1);
     await focus('copy-dest');await chord('v',86);
     const ui=await ev("({dialog:!!document.querySelector('.move__dialog'),error:document.querySelector('.move__dialog .move__error')?.textContent,confirmDisabled:document.querySelector('.move__dialog .modal__actions button:last-child')?.disabled})");
     report.cp10HeldRefresh={held:heldCopyTree.length,requests:count(),ui};
     console.log('CP10 held refresh evidence',JSON.stringify(report.cp10HeldRefresh));
     assert.equal(ui.dialog,true,'held refresh must expose second paste dialog');
     assert.equal(ui.confirmDisabled,false,'observe existing enabled confirmation');
     await click('.move__dialog .modal__actions button:last-child');
     await wait("!!document.querySelector('.move__dialog .move__error')");
     report.cp10HeldConfirm={requests:count(),error:await ev("document.querySelector('.move__dialog .move__error')?.textContent"),responses:report.responses.filter(q=>q.path==='/api/files/copy')};
     console.log('CP10 held confirm evidence',JSON.stringify(report.cp10HeldConfirm));
     await shot('copy-held-confirm');
     assert.equal(report.cp10HeldConfirm.requests,before+2,'held confirmation reaches Host');
     assert.equal(report.cp10HeldConfirm.responses.at(-1)?.status,409,'held collision must be rejected');
     await key('Escape',27);await wait("!document.querySelector('.move__dialog')");
   } finally {
     holdCopyTree=false;
     for(const requestId of heldCopyTree.splice(0))await send('Fetch.continueRequest',{requestId});
     await send('Fetch.disable');
   }
   assert.equal(count(),before+2);
   await wait(`(()=>{const names=[...document.querySelectorAll('.tree__name')].filter(e=>e.textContent.trim()==='copy-source.bin');return names.length===2&&names.some(n=>n.closest('li.tree__item')?.parentElement?.closest('li.tree__item')?.querySelector(':scope > .tree__row-wrap .tree__name')?.textContent==='copy-dest')})()`);
   // Copy keeps the original clipboard; a second paste to the same name must fail.
   await focus('copy-dest');await chord('v',86);await wait(openTitle);
   await click('.move__dialog .modal__actions button:last-child');
   await wait("!!document.querySelector('.move__dialog .move__error')");
   report.cp10Collision = {
     before, requests: count(),
     responses: report.responses.filter(q=>q.path==='/api/files/copy'),
     ui: await ev("({error:document.querySelector('.move__dialog .move__error')?.textContent,target:document.querySelector('#move-target-select')?.value,name:document.querySelector('#copy-target-name')?.value,rows:[...document.querySelectorAll('.tree__name')].filter(e=>e.textContent.trim()==='copy-source.bin').map(e=>e.closest('li.tree__item')?.parentElement?.closest('li.tree__item')?.querySelector(':scope > .tree__row-wrap .tree__name')?.textContent??null)})"),
   };
   console.log('CP10 collision evidence',JSON.stringify(report.cp10Collision));
   await shot('copy-collision');
   assert.equal(count(),before+3);
   assert.equal(report.cp10Collision.responses.at(-1)?.status,409,'normal collision must be rejected');
   await key('Escape',27);await wait("!document.querySelector('.move__dialog')");
   // Same-folder paste through the source row creates a separately named sibling.
   await focus('copy-source.bin');await chord('v',86);await wait(openTitle);
   assert.equal(await ev("document.querySelector('#move-target-select')?.value"),'');
   assert.equal(await ev("document.querySelector('#copy-target-name')?.value"),'copy-source-副本.bin');
   assert.equal(await ev("(()=>{const n=document.querySelector('#copy-target-name');n.focus();n.select();return document.activeElement===n})()"),true);
   await send('Input.insertText',{text:'copy-sibling.bin'});
   await wait("document.querySelector('#copy-target-name')?.value==='copy-sibling.bin'");
   await click('.move__dialog .modal__actions button:last-child');
   await wait("!document.querySelector('.move__dialog')");
   await wait("Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim()).includes('copy-sibling.bin')");
   assert.equal(count(),before+4);
   assert.equal(report.requests.filter(q=>q.path==='/api/files/move').length,moves,'copy never calls move');
   await shot('copy-applied');
 });
 await test('TR01-TR04-trash-cancel-real-recycle-restore-conflict-and-project-feedback',async()=>{
   await wait(live(B));
   const owned=process.env.WS_CI_OWNED_TEMP;
   if(!owned)throw Error('owned fixture root required');
   const root=realpathSync.native(join(owned,'side166-managed','project-a'));
   const expected=join(realpathSync.native(owned),'side166-managed','project-a');
   assert.equal(root.toLowerCase(),expected.toLowerCase(),'explicit test fixture only');
   const path=join(root,'trash-feedback.bin'),original=Buffer.from([0,255,128,11,24]),foreign=Buffer.from('external collision fixture');
   assert.deepEqual(readFileSync(path),original);
   const count=p=>report.requests.filter(q=>q.path===p&&q.method==='POST').length;
   const before=count('/api/trash/entry'),restoreBefore=count('/api/trash/restore');
   const rowPresent="Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim()).includes('trash-feedback.bin')";
   const open=async()=>{
     await wait(rowPresent);
     assert.equal(await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='trash-feedback.bin');const row=n?.closest('.tree__row');if(!row)return false;const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+5,clientY:r.y+5,button:2}));return true})()"),true);
     await click('[data-command=trash]');
     await wait("document.querySelector('[data-trash-delete]')?.dataset.trashDelete==='ready'");
     assert.equal(await ev("document.activeElement?.textContent.trim()"),'取消');
   };
   await open();
   await key('Escape',27);await wait("!document.querySelector('[data-trash-delete]')");
   assert.equal(count('/api/trash/entry'),before);
   assert.deepEqual(readFileSync(path),original);
   await open();
   await click('[data-trash-confirm=true]');
   await wait("document.querySelector('[data-trash-delete]')?.dataset.trashDelete==='result'");
   assert.equal(count('/api/trash/entry'),before+1);
   assert.equal(existsSync(path),false,'real file must be moved away');
   await click('[data-trash-open-panel=true]');
   await wait("!!document.querySelector('.trash__list')");
   const trashRow="Array.from(document.querySelectorAll('.trash__item')).find(e=>e.querySelector('.trash__name')?.textContent==='trash-feedback.bin')";
   await wait("!!("+trashRow+")");
   const restore=async()=>assert.equal(await ev("(()=>{const e=("+trashRow+")?.querySelector('.trash__actions button');if(!e||e.disabled||e.textContent.trim()!=='恢复')return false;e.click();return true})()"),true);
   // External writer creates a conflict in the isolated fixture; no overwrite.
   writeFileSync(path,foreign,{flag:'wx'});
   try {
     await restore();
     await wait("document.querySelector('[data-trash-feedback=error]')?.textContent.includes('同名')");
     assert.equal(count('/api/trash/restore'),restoreBefore+1);
     assert.deepEqual(readFileSync(path),foreign);
     await shot('trash-restore-conflict');
   } finally {
     // Only remove the exact sentinel we created, never a recovered or replaced file.
     if(existsSync(path)&&readFileSync(path).equals(foreign))unlinkSync(path);
   }
   await restore();
   await wait("document.querySelector('[data-trash-feedback=ok]')?.textContent.includes('恢复到原位置')");
   assert.equal(count('/api/trash/restore'),restoreBefore+2);
   assert.deepEqual(readFileSync(path),original);
   assert.equal(await ev("Array.from(document.querySelectorAll('.trash__actions button')).some(e=>!e.disabled&&e.textContent.trim()==='永久删除')"),false);
   await shot('trash-restore-success');
   const change=async pid=>assert.equal(await ev("(()=>{const e=document.querySelector('[aria-label=回收区项目]');if(!e)return false;e.value="+JSON.stringify(pid)+";e.dispatchEvent(new Event('change',{bubbles:true}));return true})()"),true);
   await change('project-b');
   await wait("document.querySelector('[aria-label=回收区项目]')?.value==='project-b'&&!document.querySelector('[data-trash-feedback]')");
   await wait("document.querySelector('.trash')?.textContent.includes('回收区是空的')");
   await change('project-a');
   await wait("document.querySelector('[aria-label=回收区项目]')?.value==='project-a'&&!document.querySelector('[data-trash-feedback]')");
   assert.deepEqual(readFileSync(path),original);
   await click('#workbench-nav-projects');
   await wait(rowPresent);
 });
 await test('TR05-disabled-trash-page-keeps-global-provider-and-restores-after-reenable',async()=>{
   await wait(live(B));
   const owned=process.env.WS_CI_OWNED_TEMP;
   if(!owned)throw Error('owned fixture root required');
   const root=realpathSync.native(join(owned,'side166-managed','project-a'));
   const path=join(root,'trash-feedback.bin'),original=Buffer.from([0,255,128,11,24]);
   assert.deepEqual(readFileSync(path),original);
   const count=p=>report.requests.filter(q=>q.path===p&&q.method==='POST').length;
   const plugin='weavespace.trash-page',select='[data-plugin-select="'+plugin+'"]',action='[data-plugin="'+plugin+'"]';
   const selectTrash=async()=>{
     if(await ev("document.querySelector('#workbench-nav-plugins')?.getAttribute('aria-current')!=='page'"))await click('#workbench-nav-plugins');
     await wait("!!document.querySelector("+JSON.stringify(select)+")");
     await click(select);
     await wait("!!document.querySelector("+JSON.stringify(action)+")");
   };
   const rowPresent="Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim()).includes('trash-feedback.bin')";
   const openDelete=async()=>{
     await wait(rowPresent);
     assert.equal(await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='trash-feedback.bin');const row=n?.closest('.tree__row');if(!row)return false;const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+5,clientY:r.y+5,button:2}));return true})()"),true);
     await click('[data-command=trash]');
     await wait("document.querySelector('[data-trash-delete]')?.dataset.trashDelete==='ready'");
   };
   await selectTrash();
   assert.equal(await ev("document.querySelector("+JSON.stringify(action)+")?.dataset.active"),'true');
   await click(action);
   await wait("document.querySelector("+JSON.stringify(action)+")?.dataset.active==='false'&&!document.querySelector('#workbench-nav-trash')");
   await click('#workbench-nav-projects');
   await openDelete();
   const beforeCancel=count('/api/trash/entry');
   await key('Escape',27);await wait("!document.querySelector('[data-trash-delete]')");
   assert.equal(count('/api/trash/entry'),beforeCancel,'cancel while page is disabled must send zero requests');
   assert.deepEqual(readFileSync(path),original,'cancel must preserve original bytes');
   await openDelete();
   await click('[data-trash-confirm=true]');
   await wait("document.querySelector('[data-trash-delete]')?.dataset.trashDelete==='result'");
   assert.equal(count('/api/trash/entry'),beforeCancel+1,'global provider must send exactly one real recycle request');
   assert.equal(existsSync(path),false,'the real Host must move the file while its page is disabled');
   await wait("document.querySelector('[data-trash-delete] .modal__hint')?.textContent.includes('回收区页面未启用')");
   assert.equal(await ev("document.querySelector('[data-trash-delete] [data-trash-enable-panel=true]')?.textContent.trim()"),'前往插件管理');
   assert.equal(await ev("!!document.querySelector('[data-trash-delete] [data-trash-open-panel=true]')"),false,'inactive guidance cannot expose active navigation');
   await shot('trash-disabled-result-guidance');
   await click('[data-trash-enable-panel=true]');
   await wait("document.querySelector('#workbench-nav-plugins')?.getAttribute('aria-current')==='page'&&!document.querySelector('[data-trash-delete]')");
   assert.equal(await ev("!!document.querySelector('#workbench-nav-trash')"),false,'inactive page remains unreachable from navigation');
   await selectTrash();
   assert.equal(await ev("document.querySelector("+JSON.stringify(action)+")?.dataset.active"),'false');
   await click(action);
   await wait("document.querySelector("+JSON.stringify(action)+")?.dataset.active==='true'&&!!document.querySelector('#workbench-nav-trash')");
   await click('#workbench-nav-trash');
   await wait("document.querySelector('[data-primary-page=\"plugin:weavespace.trash-page:trash\"]')?.dataset.pageKind==='trash'");
   assert.equal(await ev("document.querySelectorAll('[data-primary-page=\"plugin:weavespace.trash-page:trash\"]').length"),1);
   assert.equal(await ev("document.querySelector('[data-page-kind=trash] .workbench-page__header p')?.textContent.trim()"),'查看当前项目的回收记录，并将可以恢复的项目放回原位置。');
   const restorableRow="Array.from(document.querySelectorAll('.trash__item')).find(e=>e.querySelector('.trash__name')?.textContent.trim()==='trash-feedback.bin'&&Array.from(e.querySelectorAll('.trash__actions button')).some(b=>!b.disabled&&b.textContent.trim()==='恢复'))";
   await wait("!!("+restorableRow+")");
   const change=async pid=>assert.equal(await ev("(()=>{const e=document.querySelector('[aria-label=回收区项目]');if(!e)return false;e.value="+JSON.stringify(pid)+";e.dispatchEvent(new Event('change',{bubbles:true}));return true})()"),true);
   await change('project-b');
   await wait("document.querySelector('[aria-label=\"回收区项目\"]')?.value==='project-b'&&document.querySelector('.trash')?.textContent.includes('回收区是空的')");
   await change('project-a');
   await wait("document.querySelector('[aria-label=\"回收区项目\"]')?.value==='project-a'&&!!("+restorableRow+")");
   const beforeRestore=count('/api/trash/restore');
   assert.equal(await ev("(()=>{const row=("+restorableRow+");const b=row?.querySelector('.trash__actions button');if(!b||b.disabled||b.textContent.trim()!=='恢复')return false;b.click();return true})()"),true);
   await wait("document.querySelector('[data-trash-feedback=ok]')?.textContent.includes('恢复到原位置')");
   assert.equal(count('/api/trash/restore'),beforeRestore+1,'restore must be sent once');
   assert.deepEqual(readFileSync(path),original,'restored bytes must exactly match the original');
   await shot('trash-disabled-reenabled-restored');
 });
 await test('TR06-unknown-restore-response-retains-ledger-and-never-reposts',async()=>{
   await wait(live(B));
   const owned=process.env.WS_CI_OWNED_TEMP;
   if(!owned)throw Error('owned fixture root required');
   const root=realpathSync.native(join(owned,'side166-managed','project-a'));
   const path=join(root,'trash-feedback.bin'),original=Buffer.from([0,255,128,11,24]);
   assert.deepEqual(readFileSync(path),original);
   const count=(method,p)=>report.requests.filter(q=>q.path===p&&q.method===method).length;
   const rowPresent="Array.from(document.querySelectorAll('.tree__name'),e=>e.textContent.trim()).includes('trash-feedback.bin')";
   const openDelete=async()=>{
     await wait(rowPresent);
     assert.equal(await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==='trash-feedback.bin');const row=n?.closest('.tree__row');if(!row)return false;const r=row.getBoundingClientRect();row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.x+5,clientY:r.y+5,button:2}));return true})()"),true);
     await click('[data-command=trash]');
     await wait("document.querySelector('[data-trash-delete]')?.dataset.trashDelete==='ready'");
   };
   await click('#workbench-nav-projects');
   await openDelete();
   const trashBefore=count('POST','/api/trash/entry');
   await click('[data-trash-confirm=true]');
   await wait("document.querySelector('[data-trash-delete]')?.dataset.trashDelete==='result'");
   assert.equal(count('POST','/api/trash/entry'),trashBefore+1);
   assert.equal(existsSync(path),false);
   assert.equal(await ev("!!document.querySelector('[data-trash-delete] [data-trash-enable-panel=true]')"),false,'active result must not expose enable guidance');
   await click('[data-trash-open-panel=true]');
   await wait("!!document.querySelector('.trash__list')");
   const restorableRow="Array.from(document.querySelectorAll('.trash__item')).find(e=>e.querySelector('.trash__name')?.textContent.trim()==='trash-feedback.bin'&&Array.from(e.querySelectorAll('.trash__actions button')).some(b=>!b.disabled&&b.textContent.trim()==='恢复'))";
   await wait("!!("+restorableRow+")");
   const restoreBefore=count('POST','/api/trash/restore');
   const queryBefore=count('GET','/api/trash/op');
   const listBefore=count('GET','/api/trash');
   dropTrashRestoreResponse=false;dropTrashRestoreResponseSeen=false;blockTrashList=true;
   await send('Fetch.enable',{patterns:[
     {urlPattern:'*api/trash/restore*',requestStage:'Response'},
     {urlPattern:'*api/trash?*',requestStage:'Request'},
   ]});
   let opId=null;
   try{
     dropTrashRestoreResponse=true;
     assert.equal(await ev("(()=>{const row=("+restorableRow+");const b=row?.querySelector('.trash__actions button');if(!b||b.disabled||b.textContent.trim()!=='恢复')return false;b.click();return true})()"),true);
     for(let i=0;i<60&&!dropTrashRestoreResponseSeen;i++)await delay(100);
     assert.equal(dropTrashRestoreResponseSeen,true,'restore response must be dropped after Host has handled it');
     await wait("(()=>{try{return JSON.parse(localStorage.getItem('ws:trash-pending:v1')||'null')?.records?.length===1}catch{return false}})()");
     const pending=JSON.parse(await ev("localStorage.getItem('ws:trash-pending:v1')"));
     assert.equal(pending.records.length,1,'one restore must reserve one durable pending record');
     assert.equal(pending.records[0].workspaceKey,B);
     assert.equal(pending.records[0].projectId,'project-a');
     opId=pending.records[0].opId;
     await wait("!!document.querySelector('[data-trash-feedback=warn]')");
     assert.equal(count('POST','/api/trash/restore'),restoreBefore+1,'the response loss must not cause a second POST');
     assert.equal(count('GET','/api/trash/op'),queryBefore+1,'UNKNOWN allows exactly one read-only operation query');
     assert.equal(count('GET','/api/trash'),listBefore+1,'the first confirming list is deliberately unavailable');
     assert.deepEqual(readFileSync(path),original,'Host applied the restore before its response was dropped');
     assert.match(opId,/^[a-z0-9][a-z0-9_-]{7,63}$/,'pending ledger retains the exact restore operation identity');
     await shot('trash-unknown-ledger-held');
   }finally{
     dropTrashRestoreResponse=false;blockTrashList=false;
     await send('Fetch.disable').catch(()=>undefined);
   }
   await click('[aria-label=\"刷新回收区\"]');
   await wait("(()=>{try{return JSON.parse(localStorage.getItem('ws:trash-pending:v1')||'{\"version\":1,\"records\":[]}').records.length===0}catch{return false}})()");
   const restoredRows="Array.from(document.querySelectorAll('.trash__item')).filter(e=>e.querySelector('.trash__name')?.textContent.trim()==='trash-feedback.bin')";
   await wait("("+restoredRows+").length>=2&&("+restoredRows+").every(e=>!Array.from(e.querySelectorAll('.trash__actions button')).some(b=>!b.disabled&&b.textContent.trim()==='恢复'))");
   assert.equal(count('POST','/api/trash/restore'),restoreBefore+1,'refresh/reconcile must not replay the restore');
   assert.equal(count('GET','/api/trash/op'),queryBefore+1,'no second operation query is needed');
   assert.deepEqual(readFileSync(path),original);
   await shot('trash-unknown-ledger-reconciled');
   await click('#workbench-nav-projects');await wait(rowPresent);
 });
 await test('LP01-side-preferred-plugin-survives-disable-resize-reenable',async()=>{
   await wait(live(B));
   const before=await ev("JSON.stringify(window.__wsLifecycle().tabs)");
   const panel='.ws-side-dock [role=tab][aria-label="窗格概览"]';
   const plugin='weavespace.workspace-summary';
   await wait("!!document.querySelector("+JSON.stringify(panel)+")");
   await click(panel);
   await wait("!!document.querySelector('.ws-summary-panel')");
   await wait("JSON.parse(localStorage.getItem("+JSON.stringify(prefix+B)+")||'{}').selectedKey==="+JSON.stringify(owner));
   const start=JSON.parse(await raw(B));
   const pluginToggle=async active=>{
     await click('#workbench-nav-plugins');
     await wait("!!document.querySelector("+JSON.stringify('[data-plugin-select="'+plugin+'"]')+")");
     await click('[data-plugin-select="'+plugin+'"]');
     const control='[data-plugin="'+plugin+'"]';
     await wait("document.querySelector("+JSON.stringify(control)+")?.dataset.active==="+JSON.stringify(String(!active)));
     await click(control);
     await wait("document.querySelector("+JSON.stringify(control)+")?.dataset.active==="+JSON.stringify(String(active)));
     await click('#workbench-nav-projects');
   };
   await pluginToggle(false);
   await wait("!document.querySelector("+JSON.stringify(panel)+")");
   assert.equal(JSON.parse(await raw(B)).selectedKey,owner);
   await wait("!!document.querySelector('.ws-side-dock__resize')");
   await ev("document.querySelector('.ws-side-dock__resize').focus()");
   await key('ArrowLeft',37);
   await wait("JSON.parse(localStorage.getItem("+JSON.stringify(prefix+B)+")||'{}').preferredWidth!=="+start.preferredWidth);
   const resized=JSON.parse(await raw(B));assert.equal(resized.selectedKey,owner);
   await click('.ws-side-dock__toggle');await wait("document.querySelector('.ws-side-dock__toggle')?.getAttribute('aria-expanded')==='false'");
   assert.equal(JSON.parse(await raw(B)).selectedKey,owner);
   await pluginToggle(true);
   await wait("document.querySelector("+JSON.stringify(panel)+")?.getAttribute('aria-selected')==='true'");
   assert.equal(await expanded(),'false','re-enable must not expand the container');
   await click('.ws-side-dock__toggle');await wait("!!document.querySelector('.ws-summary-panel')");
   assert.equal(JSON.parse(await raw(B)).selectedKey,owner);
   assert.equal(JSON.parse(await raw(B)).preferredWidth,resized.preferredWidth);
   assert.equal(await ev("JSON.stringify(window.__wsLifecycle().tabs)"),before);
   assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);
   await shot('side-preferred-reenabled');
 });
 await test('OD04-OD06-opened-document-pointer-keyboard-order-and-refresh',async()=>{
   await wait(live(B));
   const names=()=>ev("Array.from(document.querySelectorAll('.docbar__file .docbar__filename'),e=>e.textContent.trim())");
   const open=async name=>{
     assert.equal(await ev("(()=>{const n=[...document.querySelectorAll('.tree__name')].find(e=>e.textContent.trim()==="+JSON.stringify(name)+");if(!n)return false;n.closest('.tree__row').click();return true})()"),true);
     await wait("Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).includes("+JSON.stringify(name)+")");
   };
   await open('order-a.md');await open('order-b.md');
   await wait("window.__wsLifecycle?.()?.writeReadiness?.ready===true");
   const storageKey='ws:preferences:v1:opened-order:'+B;
   const orderRaw=()=>ev("localStorage.getItem("+JSON.stringify(storageKey)+")");
   const snapshotKey='ws:workspace:v1:record:'+B;
   const v1=await ev("localStorage.getItem("+JSON.stringify(snapshotKey)+")");
   const lifecycle=()=>ev("JSON.stringify({tabs:window.__wsLifecycle().tabs,groups:window.__wsLifecycle().groups,tree:window.__wsLifecycle().tree})");
   const before=await lifecycle(),beforeRequests=report.requests.filter(q=>q.method==='POST'&&['/api/open','/api/edit','/api/save','/api/close'].includes(q.path)).length;
   const focus=async name=>assert.equal(await ev("(()=>{const n=[...document.querySelectorAll('.docbar__file')].find(e=>e.querySelector('.docbar__filename')?.textContent.trim()==="+JSON.stringify(name)+");if(!n)return false;n.focus();return document.activeElement===n})()"),true);
   const chord=async(k,code)=>{await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k,modifiers:9,windowsVirtualKeyCode:code});await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k,modifiers:9,windowsVirtualKeyCode:code});};
   const relative=async(a,b)=>{const n=await names();return n.indexOf(a)<n.indexOf(b)};
   assert.equal(await relative('order-a.md','order-b.md'),true);
   await focus('order-b.md');await chord('ArrowLeft',37);
   await wait("Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-b.md')<Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-a.md')");
   assert.ok(await orderRaw(),'verified explicit keyboard reorder persisted');
   // Actual pointer coordinates, not synthetic state dispatch. Reveal the adjacent pair.
   const points=await ev(`(()=>{const strip=document.querySelector('.docbar__strip');const a=[...strip.querySelectorAll('.docbar__file')].find(e=>e.querySelector('.docbar__filename').textContent==='order-a.md');const b=[...strip.querySelectorAll('.docbar__file')].find(e=>e.querySelector('.docbar__filename').textContent==='order-b.md');strip.scrollLeft=b.offsetLeft-strip.offsetLeft-30;const s=strip.getBoundingClientRect(),ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();const x=ar.left+ar.width/2,y=ar.top+ar.height/2,tx=br.left+Math.min(12,br.width/4);if(x<=s.left+24||x>=s.right-24||tx<=s.left+24||tx>=s.right-24)return null;return {x,y,tx}})()`);
   assert.ok(points,'both adjacent drag targets must be visible');
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x:points.x,y:points.y,button:'left',buttons:1,clickCount:1});
   await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:points.tx,y:points.y,button:'left',buttons:1});
   await wait("!!document.querySelector('[data-doc-drag-active]')");
   await shot('docbar-drag-mark');
   await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:points.tx,y:points.y,button:'left',buttons:0,clickCount:1});
   await wait("Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-a.md')<Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-b.md')");
   await focus('order-b.md');await chord('ArrowLeft',37);
   await wait("Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-b.md')<Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-a.md')");
   const saved=await orderRaw();const record=JSON.parse(saved);
   assert.equal(record.workspaceKey,B);
   assert.ok(record.order.indexOf(JSON.stringify(['project-a','order-b.md']))<record.order.indexOf(JSON.stringify(['project-a','order-a.md'])));
   assert.equal(await lifecycle(),before,'only visual order may change; all drafts and view identities unchanged');
   assert.equal(report.requests.filter(q=>q.method==='POST'&&['/api/open','/api/edit','/api/save','/api/close'].includes(q.path)).length,beforeRequests);
   assert.equal(await ev("localStorage.getItem("+JSON.stringify(snapshotKey)+")"),v1,'strict V1 snapshot unchanged');
   assert.equal(await ev("localStorage.getItem("+JSON.stringify('ws:preferences:v1:opened-order:'+foreign)+")"),null);
   await shot('docbar-order-saved');
   // Reload only this disposable test workspace. Reopening clean fixture files in the
   // opposite order proves the preference does not manufacture V1 membership.
   assert.equal(await ev("window.__wsLifecycle().tabs.some(t=>t.dirty)"),true,'disposable fixture still has genuine unsaved edits');
   const dialogStart=report.dialogs.length;
   allowFixtureReload=true;
   try { await reload(); } finally { allowFixtureReload=false; }
   assert.deepEqual(report.dialogs.slice(dialogStart),[{type:'beforeunload',accepted:true}],'explicit test-only acceptance of native leave guard');
   await wait(live(B));await wait("window.__wsLifecycle?.()?.writeReadiness?.ready===true");
   await open('order-a.md');await open('order-b.md');
   await wait("Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-b.md')<Array.from(document.querySelectorAll('.docbar__filename'),e=>e.textContent.trim()).indexOf('order-a.md')");
   assert.equal(await orderRaw(),saved,'read-only hydration does not overwrite the order');
   await shot('docbar-order-reloaded');
 });
 await test('DG01-on-demand-local-diagnostics-no-mutations-and-failure-recovery',async()=>{
   await wait(live(B));await wait("window.__wsLifecycle?.()?.writeReadiness?.ready===true");
   const tabs=await ev("JSON.stringify(window.__wsLifecycle().tabs)");
   const before=report.requests.length;
   await click('#workbench-nav-diagnostics');await wait("!!document.querySelector('[data-diagnostics-check]')");
   assert.equal(await ev("!!document.querySelector('[data-diagnostics-result]')"),false);
   await delay(200);
   assert.equal(report.requests.length,before,'entering diagnostics does not poll Host');
   await click('[data-diagnostics-check]');
   await wait("document.querySelector('[data-diagnostics-host]')?.dataset.diagnosticsHost==='ready'");
   assert.equal(await ev("document.querySelector('[data-diagnostics-identity]').dataset.diagnosticsIdentity"),'match');
   assert.equal(await ev("document.querySelector('[data-diagnostics-ai]').dataset.diagnosticsAi"),'disabled');
   assert.deepEqual(report.requests.slice(before).map(q=>q.method+' '+q.path).sort(),['GET /api/extensions/ai/availability','GET /api/health']);
   assert.equal(await ev("document.querySelector('[data-diagnostics-result]').textContent.includes("+JSON.stringify(B)+")"),false,'do not display raw workspace identity');
   await shot('diagnostics-ready');
   blockDiagnosticHealth=true;await send('Fetch.enable',{patterns:[{urlPattern:'*/api/health',requestStage:'Request'}]});
   try{
    await click('[data-diagnostics-check]');
    await wait("document.querySelector('[data-diagnostics-host]')?.dataset.diagnosticsHost==='unreachable'");
    assert.equal(await ev("document.querySelector('[data-diagnostics-identity]').dataset.diagnosticsIdentity"),'unconfirmed');
    await shot('diagnostics-unreachable');
   }finally{blockDiagnosticHealth=false;await send('Fetch.disable');}
   await click('[data-diagnostics-check]');
   await wait("document.querySelector('[data-diagnostics-host]')?.dataset.diagnosticsHost==='ready'");
   assert.equal(await ev("document.querySelector('[data-diagnostics-identity]').dataset.diagnosticsIdentity"),'match');
   assert.deepEqual(report.requests.slice(before).map(q=>q.method+' '+q.path).sort(),Array(3).fill(['GET /api/extensions/ai/availability','GET /api/health']).flat().sort());
   await click('#workbench-nav-projects');await wait("!!document.querySelector('.docbar__file')");
   assert.equal(await ev("JSON.stringify(window.__wsLifecycle().tabs)"),tabs);
 });
 await test('SET04-native-modal-exact-dock-order-empty-slots-and-independent-selection',async()=>{
  await click('#workbench-nav-plugins');
  const plugin='weavespace.ai-chat',control='[data-plugin="'+plugin+'"]';
  await wait("!!document.querySelector("+JSON.stringify('[data-plugin-select="'+plugin+'"]')+")");
  await click('[data-plugin-select="'+plugin+'"]');
  await wait("!!document.querySelector("+JSON.stringify(control)+")");
  if(await ev("document.querySelector("+JSON.stringify(control)+").dataset.active")!=='true')await click(control);
  await wait("document.querySelector("+JSON.stringify(control)+")?.dataset.active==='true'");
  await click('#workbench-nav-projects');
  await wait("document.querySelectorAll('.ws-side-dock__tabs [role=tab]').length>=2");
  const dock=".ws-side-dock__tabs [role=tab]";
  const state=()=>ev(`JSON.stringify({tabs:window.__wsLifecycle().tabs,groups:window.__wsLifecycle().groups,selected:[...document.querySelectorAll('${dock}[aria-selected=true]')].map(x=>x.id),expanded:document.querySelector('.ws-side-dock__toggle').getAttribute('aria-expanded')})`);
  const before=await state(),requests=report.requests.length;
  const names=await ev(`[...document.querySelectorAll('${dock}')].map(e=>e.getAttribute('aria-label'))`);
  const page='plugin:weavespace.project-workbench:projects';
  const placements=await ev(`[...document.querySelectorAll('${dock}')].map(e=>e.dataset.placementKey)`);
  assert.deepEqual(placements,[JSON.stringify([page,'side-dock','weavespace.workspace-summary','pane-summary']),JSON.stringify([page,'side-dock','weavespace.ai-chat','ai-chat'])]);
  await ev("document.querySelector('.ws-side-dock__settings').focus()");
  const blockers=await ev("[...document.querySelectorAll('dialog[open],[aria-modal=true],[role=menu]')].filter(n=>!n.matches('.ws-settings')&&n.getClientRects().length>0&&!n.closest('[hidden],[inert]')).map(n=>({tag:n.tagName,cls:n.className,role:n.getAttribute('role'),open:n.open}))");
  assert.deepEqual(blockers,[],'no unrelated modal should block opening');
  await click('.ws-side-dock__settings');
  try{await wait("document.querySelector('.ws-settings')?.open===true&&!!document.querySelector('.ws-settings [role=tab][aria-selected=true]')");}
  catch(e){
   console.error('SET04 modal diagnostic',JSON.stringify(await ev("(()=>{const d=document.querySelector('.ws-settings');return {present:!!d,open:d?.open,rects:d?.getClientRects().length,tabs:d?.querySelectorAll('[role=tab]').length,active:document.activeElement?.className,triggerDisabled:document.querySelector('.ws-side-dock__settings')?.disabled}})()")));
   await shot('settings-open-failure');throw e;
  }
  assert.equal(await ev("document.querySelectorAll('.ws-settings[open]').length"),1);
  assert.deepEqual(await ev("[...document.querySelectorAll('.ws-settings [role=tab]')].map(e=>e.textContent.trim().slice(1))"),names);
  assert.equal(await ev("document.querySelector('.ws-settings [role=tab][aria-selected=true]').textContent.trim().slice(1)"),await ev(`document.querySelector('${dock}[aria-selected=true]').getAttribute('aria-label')`));
  assert.equal(await ev("document.querySelector('.ws-settings [role=tabpanel]:not([hidden])').textContent.includes('暂无设置')"),true);
  // Settings pages are mounted only for the selected entry. Visit AI Chat explicitly,
  // verify its unavailable state and absence of credential controls, then switch back
  // to the empty slot. Settings selection must never alter the Dock selection.
  await click('[data-settings-key="weavespace.ai-chat:ai-chat"]');
  await wait("document.querySelector('[data-settings-key=\"weavespace.ai-chat:ai-chat\"][aria-selected=true]')!==null");
  // This fixture has no ordinary AI Host. Require the actual unavailable state,
  // not the transient negotiation screen or an empty password input.
  await wait("document.querySelector('.ws-ai-settings')?.textContent.includes('普通 AI Host 未启用')===true");
  assert.equal(await ev("!!document.querySelector('.ws-settings input[type=password]')"),false,'unavailable Host cannot configure credentials');
  await shot('settings-ai-status');
  await ev("document.querySelector('.ws-settings [role=tab][aria-selected=true]').focus()");
  // The initial empty summary slot precedes AI Chat in the actual Dock order.
  // End selects the last slot, Home selects the first; assert both exact identities.
  const orderedKeys=await ev("[...document.querySelectorAll('.ws-settings [role=tab]')].map(e=>e.dataset.settingsKey)");
  assert.equal(orderedKeys[0],'weavespace.workspace-summary:pane-summary');
  assert.equal(orderedKeys.at(-1),'weavespace.ai-chat:ai-chat');
  assert.deepEqual(orderedKeys,placements.map(value=>JSON.parse(value).slice(2).join(':')),'settings use old owner:id selection keys in actual region order');
  report.workbenchRegionSettings={placements,orderedKeys};
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Home',code:'Home',windowsVirtualKeyCode:36});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Home',code:'Home',windowsVirtualKeyCode:36});
  await wait("document.querySelector('.ws-settings [role=tab]:first-child').getAttribute('aria-selected')==='true'");
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Home',code:'Home',windowsVirtualKeyCode:36});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Home',code:'Home',windowsVirtualKeyCode:36});
  await wait("document.querySelector('.ws-settings [role=tab]:first-child').getAttribute('aria-selected')==='true'");
  assert.equal(await state(),before,'settings selection must never select a Dock panel or alter documents');
  assert.equal(await ev("document.querySelector('.ws-settings [role=tabpanel]:not([hidden])').textContent.includes('暂无设置')"),true,'empty slot is restored independently');
  assert.equal(await ev("!!document.querySelector('.ws-ai-settings')"),false,'inactive settings page is unmounted');
  await shot('settings-empty-slot');
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait("!document.querySelector('.ws-settings').open&&document.activeElement.classList.contains('ws-side-dock__settings')");
  assert.equal(await state(),before);
  assert.ok(report.requests.slice(requests).every(q=>q.method==='GET'&&q.path==='/api/extensions/ai/availability'),'empty settings makes no request; AI page may only check disabled Host availability');
  await click('.ws-side-dock__settings');await wait("document.querySelector('.ws-settings').open");
  await click('[data-settings-close]');await wait("!document.querySelector('.ws-settings').open");
  assert.equal(await state(),before);
 });
 await test('P06B-real-bottom-region-identity-and-legacy-selection',async()=>{
  const key='ws:preferences:v1:bottom-dock',dock='.ws-dock',toggle=dock+'__toggle';
  const before=await ev("localStorage.getItem("+JSON.stringify(key)+")"),wasExpanded=await ev("document.querySelector('.ws-dock').dataset.expanded==='true'");
  const edits=report.requests.filter(q=>q.path==='/api/edit'||q.path==='/api/save').length;
  const page='plugin:weavespace.project-workbench:projects',placement=JSON.stringify([page,'bottom-dock','weavespace.dock-status','workspace-status']);
  assert.equal(await ev("document.querySelector('.ws-dock').dataset.pageRegion"),'bottom-dock');
  try{
   if(!wasExpanded)await click(toggle);
   await wait("!!document.querySelector('.ws-dock [role=tab][aria-selected=true]')");
   const facts=await ev("({tabs:[...document.querySelectorAll('.ws-dock [role=tab]')].map(e=>e.dataset.placementKey),panels:[...document.querySelectorAll('.ws-dock [role=tabpanel]')].map(e=>e.dataset.placementKey),selected:document.querySelector('.ws-dock [role=tab][aria-selected=true]').textContent.trim()})");
   assert.deepEqual(facts,{tabs:[placement],panels:[placement],selected:'工作区状态'});
   await click('.ws-dock [role=tab][aria-selected=true]');
   const stored=await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))");
   assert.deepEqual(stored,{version:1,expanded:true,selectedKey:'weavespace.dock-status:workspace-status'});
   await shot('p06b-bottom-region');
   report.workbenchBottomRegion={facts,stored};
  }finally{
   if(!wasExpanded&&await ev("document.querySelector('.ws-dock').dataset.expanded==='true'"))await click(toggle);
   await ev("(()=>{const key="+JSON.stringify(key)+",value="+JSON.stringify(before)+";if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);return true})()");
  }
  assert.equal(report.requests.filter(q=>q.path==='/api/edit'||q.path==='/api/save').length,edits);
 });
 exit=report.cases.length===23&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'browser166-layout.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit,fatal:report.fatal}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
