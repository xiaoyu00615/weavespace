// REL-FINAL-04C-R3: real browser, production Shell/Host, two same-origin tabs.
// No production instrumentation or fake edit/save. Storage observation only.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync,mkdirSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {readUnsavedMarks} from '../../apps/shell/src/state/unsaved-marks.ts';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
const fixture=process.env.WS_MARK_BROWSER_FIXTURE,owned=process.env.WS_CI_OWNED_TEMP;
if(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true'||!url||new URL(url).hostname!=='127.0.0.1'
 ||!Number.isInteger(port)||!dir||!fixture||!owned||dirname(realpathSync.native(fixture)).toLowerCase()!==realpathSync.native(owned).toLowerCase())throw Error('Owned isolated CI required');
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(sha,process.env.GITHUB_SHA);
const report={sha,scope:'real Chrome, production Shell and real Managed Multi Host, isolated project files',cases:[],pages:[],events:[]};
const pages=[];let exit=2;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async(path,method='GET')=>{const r=await fetch('http://127.0.0.1:'+port+path,{method,signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json();};
const OBS=String.raw`(()=>{
 window.__mr3Writes=[];
 for(const op of ['setItem','removeItem']){
  const original=Storage.prototype[op];
  Storage.prototype[op]=function(key,...args){
   if(this===localStorage && String(key).startsWith('ws:workspace:v1:')){
    window.__mr3Writes.push({op,key:String(key),value:op==='setItem'?String(args[0]):null});
   }
   return original.call(this,key,...args);
  };
 }
})()`;
class Page {
 constructor(tag,target){this.tag=tag;this.id=target.id;this.target=target;this.seq=0;this.pending=new Map();this.requests=[];}
 async attach(){
  this.ws=new WebSocket(this.target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('CDP attach timeout')),5000);this.ws.onopen=()=>{clearTimeout(t);resolve();};this.ws.onerror=()=>{clearTimeout(t);reject(Error('CDP attach error'));};});
  this.ws.onmessage=e=>{
   const m=JSON.parse(e.data),p=this.pending.get(m.id);
   if(p){this.pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);return;}
   if(m.method==='Page.javascriptDialogOpening')void this.send('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{});
   if(m.method==='Network.requestWillBeSent'){const q=m.params.request,path=new URL(q.url).pathname;if(path.startsWith('/api/'))this.requests.push({phase:'request',id:m.params.requestId,path,method:q.method});}
   if(m.method==='Network.responseReceived'){const q=m.params.response,path=new URL(q.url).pathname;if(path.startsWith('/api/'))this.requests.push({phase:'response',id:m.params.requestId,path,status:q.status});}
  };
  await this.send('Page.enable');await this.send('Runtime.enable');await this.send('Network.enable');
  await this.send('Page.addScriptToEvaluateOnNewDocument',{source:OBS});
  report.pages.push({tag:this.tag,targetId:this.id});pages.push(this);return this;
 }
 send(method,params={}){
  return new Promise((resolve,reject)=>{const id=++this.seq,timer=setTimeout(()=>{this.pending.delete(id);reject(Error(this.tag+' timeout '+method));},12000);this.pending.set(id,{resolve,reject,timer});this.ws.send(JSON.stringify({id,method,params}));});
 }
 async ev(expression){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
 async wait(expr,label=expr){for(let i=0;i<150;i++){try{if(await this.ev(expr))return;}catch{}await delay(100);}throw Error(this.tag+' wait failed: '+label);}
 async until(fn,label){for(let i=0;i<150;i++){if(await fn())return;await delay(100);}throw Error(this.tag+' wait failed: '+label);}
 async navigate(reload=false){await this.send('Page.bringToFront');await this.send(reload?'Page.reload':'Page.navigate',reload?{ignoreCache:true}:{url});await this.wait("document.readyState==='complete'&&!!window.__wsLifecycle&&!!window.__mr3Writes",'fresh app');}
 async raw(key){return this.ev('localStorage.getItem('+JSON.stringify(key)+')');}
 async set(key,value){await this.ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(value)+')');}
 async writes(){return this.ev('window.__mr3Writes.slice()');}
 async projection(){return this.ev('window.__wsLifecycle()');}
 async open(name,body){
  await this.send('Page.bringToFront');
  await this.wait("Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent==="+JSON.stringify(name)+")",'tree '+name);
  assert.equal(await this.ev("(()=>{const e=Array.from(document.querySelectorAll('.tree__name')).find(e=>e.textContent==="+JSON.stringify(name)+");if(!e)return false;e.closest('.tree__row').click();return true})()"),true);
  await this.wait("document.querySelector('.editor__area')?.value.includes("+JSON.stringify(body)+")",'editor '+name);
 }
 async type(text){
  await this.send('Page.bringToFront');
  await this.ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
  await this.send('Input.insertText',{text});
  await this.wait("document.querySelector('.editor__area')?.value.includes("+JSON.stringify(text)+")&&!!document.querySelector('.statusbar__dirty')",'dirty actual editor');
 }
 async shot(name){const r=await this.send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'browser167-race-'+name+'.png'),Buffer.from(r.data,'base64'));}
 async capture(label){report.events.push({label,tag:this.tag,projection:await this.projection(),writes:await this.writes(),requests:[...this.requests]});}
 close(){for(const p of this.pending.values())clearTimeout(p.timer);this.ws?.close();}
}
const prefix='ws:workspace:v1:',last=prefix+'last',mp=prefix+'unsaved:',markerLast=mp+'last';
const notesText='# A / notes\n',readmeText='# A / README\n',editA='\nMR3_NOTES_EDIT',editB='\nMR3_README_EDIT';
const disk=name=>readFileSync(join(fixture,'project-a',name),'utf8');
let A,B,key,foreign,recordKey,markKey,foreignRaw,frozen,foreignRecord;
async function marks(page,k=key){
 const raw=await page.raw(mp+k);
 return readUnsavedMarks({getItem:()=>raw,setItem(){throw Error('read only');},removeItem(){throw Error('read only');}},k);
}
async function has(page,name){const r=await marks(page);return r.kind==='present'&&r.marks.some(m=>m.projectId==='project-a'&&m.path===name);}
async function run(id,fn){
 try{await fn();report.cases.push({id,ok:true});console.log(id+' PASS');}
 catch(e){report.cases.push({id,ok:false,error:e.stack??String(e)});console.error(id+' FAIL',e.stack??String(e));throw e;}
}
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 assert.equal(targets.length,1);
 report.browser=(await http('/json/version')).Browser;
 A=await new Page('A',targets[0]).attach();
 const host=await(await fetch('http://127.0.0.1:5177/api/workspace/state')).json();
 assert.equal(host.status,'APPLIED');assert.equal(host.workspaceMode,'multi');assert.equal(host.projects.length,2);
 key=host.workspaceKey;assert.match(key,/^[a-f0-9]{64}$/);
 foreign=key==='a'.repeat(64)?'b'.repeat(64):'a'.repeat(64);recordKey=prefix+'record:'+key;markKey=mp+key;
 const live="window.__wsLifecycle?.()?.mode==='live'&&window.__wsLifecycle?.()?.workspaceKey==="+JSON.stringify(key);
 await run('MR3-01 real strict layout gate with actual typing and frozen V1',async()=>{
  await A.navigate();
  assert.equal((await A.projection()).mode,'demo');
  const savedAt=new Date().toISOString();
  const seed={version:1,workspaceKey:key,savedAt,ui:{navCollapsed:false,navKey:'projects',treeCollapsed:false,auxCollapsed:false,auxTab:'ai',layout:'single',splitRatio:50,focusedPane:'primary'},activeProjectId:'project-a',expandedByProject:{'project-a':{}},tabs:[],panes:{primary:{tabIndex:null,mode:'editor'},secondary:{tabIndex:null,mode:'preview'}}};
  // Seed only valid layout metadata to select the startup route. No dirty mark seeded.
  await A.set(recordKey,JSON.stringify(seed));await A.set(last,JSON.stringify({version:1,workspaceKey:key,savedAt}));
  foreignRecord=JSON.stringify({...seed,workspaceKey:foreign});
  await A.set(prefix+'record:'+foreign,foreignRecord);
  // Delay only delivery of the genuine first project-b root response, not its
  // bytes, status, workspace membership, or any production state.
  const paused=await A.send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
    const original=window.fetch;
    let used=false;
    window.__mr3RootBarrier={held:false,released:false};
    window.fetch=async function(input,...args){
      const target=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url,location.href);
      const response=await original.call(this,input,...args);
      if(!used&&target.origin===location.origin&&target.pathname==='/api/tree'&&target.searchParams.get('projectId')==='project-b'&&!target.searchParams.get('dir')){
        used=true;
        if(!response.ok)throw Error('real root request failed');
        await new Promise(resolve=>{
          window.__mr3RootBarrier.held=true;
          window.__mr3RootBarrier.release=()=>{window.__mr3RootBarrier.released=true;resolve();};
        });
      }
      return response;
    };
  })()`});
  await A.navigate(true);await A.wait(live,'real Host identity');
  await A.wait("window.__mr3RootBarrier?.held===true",'real project-b root response held');
  await A.capture('race-before-user-takeover');
  try{
    await A.open('README.md',readmeText);
    await A.capture('race-user-open-before-root-release');
  }finally{
    await A.ev('window.__mr3RootBarrier.release()');
    await A.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:paused.identifier});
  }
  await A.capture('race-root-released');
  await A.until(async()=>{const raw=await A.raw(recordKey);return raw&&JSON.parse(raw).tabs.length===1&&JSON.parse(raw).tabs[0].path==='README.md';},'one-tab V1 baseline');
  await delay(700);frozen=await A.raw(recordKey);
  await A.open('notes.md',notesText);
  await A.wait("Object.values(window.__wsLifecycle().groups).some(g=>g.viewInstanceIds.length>1)",'actual membership gap');
  await A.capture('pre-edit-write-readiness');
  let readySamples=0;
  await A.until(async()=>{
   const r=await A.ev('window.__wsLifecycle().writeReadiness');
   if(r?.ready){readySamples++;return readySamples>=3;}
   readySamples=0;return false;
  },'verified Multi workspace, open write gate, and settled restorer before typing');
  await A.capture('verified-writer-ready');
  await A.type(editA);
  await A.until(()=>has(A,'notes.md'),'actual independent mark');
  await delay(700);
  assert.equal(await A.raw(recordKey),frozen,'strict V1 must remain byte-for-byte frozen');
  assert.equal(disk('notes.md'),notesText);assert.equal(disk('README.md'),readmeText);
  assert.equal(A.requests.filter(r=>r.phase==='request'&&r.path==='/api/save').length,0);
  assert.equal(await A.raw(prefix+'record:'+foreign),foreignRecord);
  // Foreign record copied as real valid mark bytes with own key, not linked to Host.
  const local=JSON.parse(await A.raw(markKey));foreignRaw=JSON.stringify({...local,workspaceKey:foreign});
  await A.set(mp+foreign,foreignRaw);
  await A.capture('strict-layout');await A.shot('strict-layout');
 });
 await run('MR3-02 second same-origin page startup reads marker-only warning, never automatically opens notes',async()=>{
  const target=await http('/json/new?about:blank','PUT');
  B=await new Page('B',target).attach();assert.notEqual(A.id,B.id);
  await B.navigate();await B.wait(live,'second Host identity');
  await B.wait("window.__wsLifecycle().notice.includes('未自动恢复')&&window.__wsLifecycle().notice.includes('正文未持久化')",'truthful restart warning');
  const state=await B.projection();
  assert.ok(state.tabs.every(t=>!t.buffer.includes('MR3_NOTES_EDIT')));
  assert.ok(state.tabs.every(t=>!t.docId.endsWith('notes.md')),'marker-only must not auto-open');
  assert.equal(await has(B,'notes.md'),true);
  assert.equal(await B.raw(mp+foreign),foreignRaw);
  assert.equal(disk('notes.md'),notesText);
  await B.capture('second-startup');await B.shot('second-startup');
 });
 await run('MR3-03 separate page actual edit retains both shared-storage marks',async()=>{
  await B.open('README.md',readmeText);
  const begin=(await B.writes()).length;
  await B.type(editB);
  await B.until(async()=>await has(B,'README.md')&&await has(B,'notes.md'),'union after B actual edit');
  const writes=(await B.writes()).slice(begin);
  assert.ok(writes.some(w=>w.op==='setItem'&&w.key===markKey&&JSON.parse(w.value).marks.some(m=>m.path==='README.md')),'B must itself write new mark');
  assert.equal(await A.raw(markKey),await B.raw(markKey),'same origin, shared bytes (not two independent stores)');
  assert.equal(await B.raw(mp+foreign),foreignRaw);assert.equal(disk('README.md'),readmeText);
  await B.capture('B-actual-write');await B.shot('B-dirty');
 });
 await run('MR3-04 confirmed actual save consumes only notes and preserves B dirty mark',async()=>{
  await A.send('Page.bringToFront');
  await A.wait("document.querySelector('.editor__area')?.value.includes('MR3_NOTES_EDIT')",'A original dirty editor');
  const begin=A.requests.length;
  await A.wait("!!document.querySelector('.toolbar__save[aria-label=\"保存\"]:not(:disabled)')",'save enabled');
  assert.equal(await A.ev("(()=>{const e=document.querySelector('.toolbar__save[aria-label=\"保存\"]:not(:disabled)');if(!e)return false;e.click();return true})()"),true);
  await A.until(async()=>disk('notes.md')===notesText+editA,'real disk commit');
  await A.until(async()=>!(await has(A,'notes.md'))&&await has(A,'README.md'),'precise marker consumption');
  assert.ok(A.requests.slice(begin).some(r=>r.phase==='response'&&r.path==='/api/save'&&r.status===200));
  assert.equal(disk('README.md'),readmeText);assert.equal(await A.raw(mp+foreign),foreignRaw);
  await A.capture('A-saved');await A.shot('A-saved');
 });
 await run('MR3-05 stale page cannot resurrect consumed marker after a subsequent real autosave',async()=>{
  await B.send('Page.bringToFront');
  const begin=(await B.writes()).length;
  await B.type('\nMR3_README_SECOND_EDIT');
  // Dirty marker digest may not change when same document receives more text.
  // Open a separate clean file to drive a real layout autosave, then dirty it.
  await B.wait("Array.from(document.querySelectorAll('.tree__name')).some(e=>e.textContent==='notes.md')",'tree available');
  // Deliberate second independent mark from project B, using visible tree selection.
  const clickB=await B.ev("(()=>{const e=Array.from(document.querySelectorAll('.tree__name')).find(e=>e.textContent==='doc.md');if(!e)return false;e.closest('.tree__row').click();return true})()");
  assert.equal(clickB,true,'project-b doc.md must be visible in multi tree');
  await B.wait("document.querySelector('.editor__area')?.value.includes('# B / doc')",'B project-b editor');
  await B.type('\nMR3_PROJECT_B_EDIT');
  await B.until(async()=>{const r=await marks(B);return r.kind==='present'&&r.marks.some(m=>m.projectId==='project-b'&&m.path==='doc.md');},'B subsequent new-mark commit');
  const after=(await B.writes()).slice(begin);
  assert.ok(after.some(w=>w.op==='setItem'&&w.key===markKey&&JSON.parse(w.value).marks.some(m=>m.projectId==='project-b'&&m.path==='doc.md')),'actual subsequent B write required');
  await B.capture('B-stale-after-save');await B.shot('B-stale-after-save');
  assert.equal(await has(B,'notes.md'),false,'consumed note must not be resurrected by stale page memory');
  assert.equal(await has(B,'README.md'),true);
  assert.equal(await B.raw(mp+foreign),foreignRaw);
  assert.equal(disk('notes.md'),notesText+editA);
  assert.equal(disk('README.md'),readmeText);
  assert.equal(readFileSync(join(fixture,'project-b','doc.md'),'utf8'),'# B / doc\n');
 });
 await run('MR3-06 real page reload preserves remaining warnings without claiming saved body restoration',async()=>{
  // Reload B while dirty; actual beforeunload dialog is handled by CDP.
  await B.navigate(true);await B.wait(live,'reloaded Host identity');
  await B.wait("window.__wsLifecycle().notice.includes('未自动恢复')&&window.__wsLifecycle().notice.includes('正文未持久化')",'reload warning');
  assert.equal(await has(B,'notes.md'),false);
  assert.equal(await has(B,'README.md'),true);
  const r=await marks(B);assert.ok(r.marks.some(m=>m.projectId==='project-b'&&m.path==='doc.md'));
  assert.equal(await B.raw(mp+foreign),foreignRaw);
  assert.equal(await B.raw(prefix+'record:'+foreign),foreignRecord);
  assert.equal(disk('notes.md'),notesText+editA);
  await B.capture('B-reload');await B.shot('B-reload');
 });
 exit=0;
}catch(e){report.fatal=e.stack??String(e);console.error(report.fatal);}
finally{
 for(const p of pages){try{await p.capture('final');}catch(e){report.events.push({tag:p.tag,captureError:String(e)});}p.close();}
 report.exit=exit;writeFileSync(join(dir,'browser167-startup-race.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({sha,cases:report.cases,exit,fatal:report.fatal}));
}
process.exit(exit);
