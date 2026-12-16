import {realpathSync} from 'node:fs';
import {createShellServer} from '../../apps/server/src/server.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {rootTokenOf} from '../../packages/storage/index.ts';
import {createDiagnosticRecorder,observeHostStart,observeHostStop} from '../../packages/observability/index.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,existsSync,mkdirSync,writeFileSync,rmSync,openSync,closeSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {verifyDiagnosticsPageLifecycle} from './diagnostics-page-lifecycle.mjs';

const root=process.cwd(),evidence=process.env.WS_DIAG_MANAGED_EVIDENCE;
if(process.platform!=='win32'||!evidence||!process.env.GITHUB_SHA)throw Error('isolated Windows CI fixture required');
mkdirSync(evidence,{recursive:true});
const chrome=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).map(p=>join(p,'Google','Chrome','Application','chrome.exe')).find(existsSync);
assert.ok(chrome,'Chrome required');
const temp=mkdtempSync(join(tmpdir(),'ws-diag-managed-')),profile=join(temp,'chrome');
const children=[];
const results=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function start(exe,args,cwd,label,env=process.env){
 const out=openSync(join(evidence,label+'.stdout.log'),'a'),err=openSync(join(evidence,label+'.stderr.log'),'a');
 try{const p=spawn(exe,args,{cwd,env,stdio:['ignore',out,err],windowsHide:true});children.push(p);return p;}
 finally{closeSync(out);closeSync(err);}
}
async function until(fn,label){for(let i=0;i<200;i++){try{const value=await fn();if(value)return value;}catch{}await delay(100);}throw Error('Timeout: '+label);}
async function freePort(){const s=createServer();await new Promise((res,rej)=>{s.once('error',rej);s.listen(0,'127.0.0.1',res);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function stop(p){
 if(p.exitCode!==null||p.signalCode!==null)return;
 const done=once(p,'exit');const killer=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{stdio:'ignore'});
 await once(killer,'exit');await Promise.race([done,delay(5000)]);
 if(p.exitCode===null&&p.signalCode===null)throw Error('Owned process did not stop');
}
async function connect(endpoint){
 const ws=new WebSocket(endpoint),pending=new Map(),apiRequests=[],pausedReads=[],failedReads=new Map();let seq=0;
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error('CDP connection failed'));};});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(m.method==='Network.requestWillBeSent'){const path=new URL(m.params.request.url).pathname;if(path.startsWith('/api/'))apiRequests.push(path);}if(m.method==='Fetch.requestPaused'&&new URL(m.params.request.url).pathname==='/api/diagnostics/read')pausedReads.push({networkId:m.params.networkId,status:m.params.responseStatusCode});if(m.method==='Network.loadingFailed')failedReads.set(m.params.requestId,{canceled:m.params.canceled===true,error:m.params.errorText});if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
 return {ws,apiRequests,pausedReads,failedReads,send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}};
}
const nav='[data-primary-nav="plugin:weavespace.profile:profile"]',page='[data-primary-page="plugin:weavespace.profile:profile"]',name='[data-profile-name]',bio='[data-profile-bio]',save='[data-profile-save]';
const select='[data-plugin-select="weavespace.profile"]',toggle='[data-plugin="weavespace.profile"]';
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
let browser,cdp,p,url;
async function ev(expression){const r=await p.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
const wait=(expr,label=expr)=>until(()=>ev(expr),label);
async function click(sel){
 await wait('!!'+q(sel)+'&&!'+q(sel)+'.disabled');
 // A mounted plugin row can be below the scrollable list viewport. Scroll first,
 // then require the real hit target to be this element or its descendant.
 await ev(q(sel)+'.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"})');
 const probe='(()=>{const el='+q(sel)+';if(!el||el.disabled)return null;const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return {x,y,w:r.width,h:r.height,hit:!!hit&&el.contains(hit),target:hit?.tagName??null,targetClass:String(hit?.className??"")}})()';
 let box;
 try{box=await until(async()=>{const b=await ev(probe);return b?.hit&&b.w>0&&b.h>0?b:null;},'visible native click target '+sel);}
 catch(e){console.log(JSON.stringify({event:'click-hit-test-failed',selector:sel,probe:await ev(probe)}));throw e;}
 console.log(JSON.stringify({event:'native-click',selector:sel,...box}));
 await p.send('Input.dispatchMouseEvent',{type:'mousePressed',x:box.x,y:box.y,button:'left',clickCount:1});
 await p.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:box.x,y:box.y,button:'left',clickCount:1});
}
async function fill(sel,value){await click(sel);await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});if(value)await p.send('Input.insertText',{text:value});assert.equal(await ev(q(sel)+'.value'),value);}
async function screenshot(id){const shot=await p.send('Page.captureScreenshot',{format:'png'});writeFileSync(join(evidence,id+'.png'),Buffer.from(shot.data,'base64'));}
function pass(id,details={}){const row={id,ok:true,...details};results.push(row);console.log(JSON.stringify(row));}
async function launch(label){
 const portFile=join(profile,'DevToolsActivePort');
 if(existsSync(portFile))rmSync(portFile);
 browser=start(chrome,['--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'--window-size=1280,900',url],root,label);
 cdp=await until(()=>browser.exitCode===null&&existsSync(portFile)&&Number(readFileSync(portFile,'utf8').split(/\r?\n/)[0]),'Chrome CDP port');
 const target=await until(async()=>{const rows=await (await fetch('http://127.0.0.1:'+cdp+'/json/list',{signal:AbortSignal.timeout(1000)})).json();return rows.find(t=>t.type==='page'&&t.url===url);},'Shell page');
 p=await connect(target.webSocketDebuggerUrl);
 await p.send('Runtime.enable');await p.send('Page.enable');await p.send('Network.enable');await p.send('Page.bringToFront');
 await wait('!!document.querySelector("#workbench-nav-projects")','Shell navigation');
}
async function closeBrowser(){
 const version=await (await fetch('http://127.0.0.1:'+cdp+'/json/version')).json();
 const b=await connect(version.webSocketDebuggerUrl);
 p.ws.close();
 const exited=once(browser,'exit');
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Browser close timeout')),10000);b.ws.onclose=()=>{clearTimeout(timer);resolve();};b.ws.send(JSON.stringify({id:1,method:'Browser.close'}));});
 await Promise.race([exited,delay(10000)]);
 assert.ok(browser.exitCode!==null||browser.signalCode!==null,'Chrome process must exit before restart');
}

const PROJ='project-diag-ci',storeDir=join(temp,'store'),project=join(temp,'project'),canary='private-diagnostic-file-canary';
const panel='[data-host-diagnostic-query]',state='[data-host-diagnostic-state]',rows='[data-host-diagnostic-row]',startQuery='[data-host-diagnostic-start]',pause='[data-host-diagnostic-pause]',next='[data-host-diagnostic-next]',source='[data-host-diagnostic-source]',level='[data-host-diagnostic-level]',moduleSelect='[data-host-diagnostic-module]';
let server,recorder,token;
const snapshot=()=>ev('Array.from(document.querySelectorAll('+JSON.stringify(rows)+'),e=>({event:e.dataset.hostDiagnosticRow,run:e.dataset.run,text:e.textContent}))');
const ready=()=>wait(q(state)+'?.dataset.hostDiagnosticState==="ready"');
const requests=()=>ev('performance.getEntriesByType("resource").filter(e=>new URL(e.name).pathname==="/api/diagnostics/read").length');
async function choose(sel,value){
 await wait('!!'+q(sel));
 await ev(q(sel)+'.scrollIntoView({block:"nearest"});'+q(sel)+'.focus()');
 const index=await ev('Array.from('+q(sel)+'.options).findIndex(o=>o.value==='+JSON.stringify(value)+')');
 assert.ok(index>=0);
 await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Home',code:'Home',windowsVirtualKeyCode:36});
 await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Home',code:'Home',windowsVirtualKeyCode:36});
 for(let i=0;i<index;i++){
  await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
  await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
 }
 await wait(q(sel)+'.value==='+JSON.stringify(value));
}
async function boot(){
 recorder=createDiagnosticRecorder([]);
 server=await observeHostStart(recorder.logger,()=>createShellServer({port:0,managedStore:{dir:storeDir},diagnosticLogger:recorder.logger,diagnosticRecorder:recorder}));
 token=(await(await fetch(server.url+'/api/session-token')).json()).token;assert.ok(token);return recorder.runId;
}
async function closeHost(){if(server){const s=server;await observeHostStop(recorder.logger,()=>s.close());server=undefined;}}
async function createFile(name){
 const r=await fetch(server.url+'/api/files/create',{method:'POST',headers:{'content-type':'application/json','x-ws-token':token,origin:server.url},body:JSON.stringify({projectId:PROJ,parentDir:'',name})});
 const v=await r.json();assert.equal(r.status,200,JSON.stringify({status:v.status,errorCode:v.errorCode}));assert.equal(v.status,'APPLIED');assert.ok(existsSync(join(project,name)));
 assert.equal(recorder.snapshot().at(-1)?.event,'FILE_OPERATION_RESULT');
}
function assertPrivate(list){const s=JSON.stringify(list);for(const secret of [project,storeDir,canary,PROJ,token])assert.ok(!s.includes(secret),'diagnostic privacy boundary');}
try{
 mkdirSync(storeDir);mkdirSync(project);
 writeFileSync(join(storeDir,'workspace.json'),serializeConfig({version:2,commitSeq:0,issuedIds:[PROJ],revoked:[],projects:[{projectId:PROJ,name:'Diagnostic CI fixture',rootDir:project,canonicalRoot:realpathSync(project),rootToken:rootTokenOf(project),grantedAt:new Date().toISOString(),grantSource:'os-dialog'}]}));
 const oldRun=await boot();await createFile(canary+'-old.md');await closeHost();
 const currentRun=await boot();assert.notEqual(currentRun,oldRun);
 const port=await freePort();url='http://127.0.0.1:'+port+'/';
 const vite=start(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'],join(root,'apps/shell'),'shell',{...process.env,WS_API_TARGET:server.url});
 await until(async()=>vite.exitCode===null&&(await fetch(url,{signal:AbortSignal.timeout(1000)})).ok,'production Shell');
 const proxy=await(await fetch(url+'api/health')).json();assert.equal(proxy.workspaceMode,'multi');assert.equal(proxy.mode,'live');
 await launch('managed-chrome');
 // Navigation is user takeover during startup restoration. Gate on the actual
 // rendered managed project before leaving the project page; never inject state.
 const startupFacts=()=>ev('(()=>({mode:document.querySelector(".toolbar__mode")?.dataset.mode??null,multi:!!document.querySelector(".tree--projects"),projectReady:!!document.querySelector(".project__ready-dot")}))()');
 const managedReady=()=>ev('document.querySelector(".toolbar__mode")?.dataset.mode==="live"&&!!document.querySelector(".tree--projects .project__ready-dot")');
 let connected=false;
 for(let i=0;i<50;i++){if(await managedReady()){connected=true;break;}await delay(100);}
 console.log(JSON.stringify({event:'C01-startup-before-navigation',...(await startupFacts())}));
 if(!connected){
  const facts=await startupFacts();
  if(facts.mode==='demo'){
   // Explicit normal user action, not an automatic connection assertion.
   await click('.toolbar__mode');
   await click('[role="group"][aria-label="模式"] .toolbar__option:first-of-type');
  }
  try{await until(managedReady,'rendered real managed project ready');}
  catch(error){console.log(JSON.stringify({event:'C01-managed-admission-failed',...(await startupFacts())}));throw error;}
 }
 console.log(JSON.stringify({event:'C01-managed-ready',...(await startupFacts())}));
 await click('#workbench-nav-diagnostics');await click('[data-diagnostic-tab=live]');
 try{await ready();}
 catch(error){console.log(JSON.stringify({event:'C01-diagnostics-entry-failed',facts:await ev('(()=>({state:document.querySelector("[data-host-diagnostic-state]")?.dataset.hostDiagnosticState??null,query:!!document.querySelector("[data-host-diagnostic-start]"),panel:!!document.querySelector("[data-host-diagnostic-query]"),mode:document.querySelector(".toolbar__mode")?.dataset.mode??null,multi:!!document.querySelector(".tree--projects")}))()')}));throw error;}
 assert.ok(await requests()>0,'live tab automatically reads without start click');
 let list=await snapshot();assert.ok(list.some(r=>r.event==='HOST_READY'));assert.ok(list.every(r=>r.run===currentRun));assertPrivate(list);
 pass('C01',{scope:'production Shell real managed Host automatic live activation',rows:list.length});
 await click(pause);await wait(q(state)+'.dataset.paused==="true"');
 const before=await snapshot(),pausedRequests=await requests();
 await createFile(canary+'-paused.md');await delay(3500);
 assert.deepEqual(await snapshot(),before);assert.equal(await requests(),pausedRequests);
 await click(pause);
 await wait('document.querySelectorAll('+JSON.stringify('[data-host-diagnostic-row="FILE_OPERATION_RESULT"]')+').length===1');await ready();
 list=await snapshot();assert.equal(list.length,before.length+1);assertPrivate(list);
 await click('[data-diagnostic-event-detail]');await wait('!!document.querySelector("[data-diagnostic-detail] dl")');const selectedBefore=await ev('document.querySelector("[data-diagnostic-detail] dl").textContent');
 await createFile(canary+'-next.md');
 await wait('document.querySelectorAll('+JSON.stringify('[data-host-diagnostic-row="FILE_OPERATION_RESULT"]')+').length===2');await ready();await click(pause);
 assert.equal((await snapshot())[0].event,'FILE_OPERATION_RESULT');assert.equal(await ev('document.querySelector("[data-diagnostic-detail] dl").textContent'),selectedBefore);assert.ok(await ev('document.querySelector("[data-selected=true]")===document.querySelectorAll("[data-host-diagnostic-row]")[1]'));
 pass('C02',{scope:'actual file create pause resume increment',rows:(await snapshot()).length});
 await choose(moduleSelect,'file');await click(startQuery);await ready();
 list=await snapshot();assert.equal(list.length,2);assert.ok(list.every(r=>r.event==='FILE_OPERATION_RESULT'&&r.run===currentRun));assertPrivate(list);
 await click(pause);await choose(level,'ERROR');await click(startQuery);await ready();assert.deepEqual(await snapshot(),[]);
 await click(pause);await choose(level,'');await choose(moduleSelect,'');await click('[data-diagnostic-tab=history]');await wait(q(state)+'?.dataset.hostDiagnosticState==="idle"');assert.deepEqual(await snapshot(),[]);await click(startQuery);await ready();
 list=await snapshot();assert.ok(list.some(r=>r.run===oldRun&&r.event==='FILE_OPERATION_RESULT'));assert.ok(list.every(r=>r.run===oldRun||r.run===currentRun));assertPrivate(list);
 assert.equal(await ev(q(next)+'.disabled'),true);
 await click('[data-diagnostic-event-detail]');await wait('!!document.querySelector("[data-diagnostic-detail] dl")');assertPrivate(await ev('document.querySelector("[data-diagnostic-detail]").textContent'));await screenshot('C03-history');pass('C03',{scope:'source filter and prior native run',rows:list.length});
 await click('#workbench-nav-projects');await wait('!'+q(panel));const offRequests=await requests();
 await createFile(canary+'-offpage.md');await delay(3200);assert.equal(await requests(),offRequests);
 await click('#workbench-nav-diagnostics');await click('[data-diagnostic-tab=live]');await ready();await click(pause);assert.equal((await snapshot()).filter(r=>r.event==='FILE_OPERATION_RESULT').length,3);
 for(const viewport of [{width:1280,height:900},{width:800,height:560}]){
  await p.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
  const g=await ev('(()=>{const p=document.querySelector(".workbench-page"),b=p.querySelector(".workbench-page__body");return {page:p.clientHeight,scroll:p.scrollHeight,body:b.clientHeight,window:document.documentElement.scrollHeight-document.documentElement.clientHeight}})()');
  assert.ok(g.page>0&&g.body>50&&g.scroll<=g.page+1&&g.window<=1,JSON.stringify({viewport,g}));
  const layout=await ev('(()=>{const t=document.querySelector(".diag-table-scroll"),d=document.querySelector(".diag-detail"),h=document.querySelector(".diag-table th"),a=t.getBoundingClientRect(),b=d.getBoundingClientRect();return {overflow:getComputedStyle(t).overflowY,sticky:getComputedStyle(h).position,side:b.left>=a.right-1,bottom:b.top>=a.bottom-1}})()');assert.equal(layout.overflow,'auto');assert.equal(layout.sticky,'sticky');assert.ok(viewport.width===800?layout.bottom:layout.side,JSON.stringify(layout));await screenshot('C04-'+viewport.width);
 }
 await p.send('Emulation.clearDeviceMetricsOverride');pass('C04',{scope:'leave/reenter and responsive viewport'});
 await choose(moduleSelect,'file');await choose('[data-diagnostic-filter-event]','FILE_OPERATION_RESULT');await choose('[data-diagnostic-filter-result]','APPLIED');await click(startQuery);await ready();await click(pause);
 assert.equal((await snapshot()).length,3);
 await click('.diag-advanced summary');await fill('[data-diagnostic-filter-run]','invalid');assert.equal(await ev(q(startQuery)+'.disabled'),true);assert.deepEqual(await snapshot(),[]);
 await fill('[data-diagnostic-filter-run]',currentRun);await click(startQuery);await ready();assert.equal((await snapshot()).length,3);
 await click('[data-diagnostic-tab=shell]');await wait('!'+q(panel));const tabRequests=await requests();await delay(3200);assert.equal(await requests(),tabRequests);
 await click('[data-shell-diagnostic-refresh]');await wait('!!document.querySelector("[data-shell-diagnostic-snapshot]")');assert.ok(await ev('document.querySelectorAll("[data-shell-diagnostic-event]").length>0'));
 await click('[data-diagnostic-tab=live]');await ready();assert.ok((await snapshot()).length>0);await click('[data-diagnostic-tab=overview]');
 await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});await wait(q('[data-diagnostic-tab=live]')+'.getAttribute("aria-selected")==="true"');
 await screenshot('UI01B-keyboard');pass('UI01B',{scope:'event/result/run filters, invalid draft, active source disposal, shell snapshot, keyboard tabs'});
 // Actual user download into an owned temporary folder; no intercepted Blob or fake API.
 const downloadDir=join(temp,'diagnostic-downloads');mkdirSync(downloadDir);
 const browserEndpoint=(await(await fetch('http://127.0.0.1:'+cdp+'/json/version')).json()).webSocketDebuggerUrl;
 const downloadControl=await connect(browserEndpoint);
 try{
  await downloadControl.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloadDir});
  await ready();await click(pause);
  const expected=await snapshot(),exportRequests=await requests();await click('[data-diagnostic-export]');
  const name=await until(()=>readdirSync(downloadDir).find(n=>/^weavespace-diagnostics-live-.*\.json$/.test(n)),'actual diagnostic JSON download');
  const exported=JSON.parse(readFileSync(join(downloadDir,name),'utf8'));assert.equal(exported.kind,'weavespace-diagnostic-snapshot');assert.equal(exported.source,'live');assert.equal(exported.scope,'loaded-filtered-rows');assert.equal(exported.partial,true);assert.equal(exported.count,expected.length);assert.deepEqual(exported.records.map(r=>r.event),expected.map(r=>r.event));assertPrivate(exported);assert.equal(await requests(),exportRequests);
  await choose(level,'ERROR');assert.equal(await ev(q('[data-diagnostic-export]')+'.disabled'),true);
  pass('DIAG04A-BROWSER',{scope:'actual browser download, loaded snapshot order, no extra request, privacy and dirty filter denial',count:exported.count});
 }finally{downloadControl.ws.close();}
 await verifyDiagnosticsPageLifecycle({ev,wait,click,fill,delay,ready,snapshot,assertPrivate,currentRun,oldRun,
  countReads:()=>p.apiRequests.filter(path=>path==='/api/diagnostics/read').length,
  createWhileDisabled:async()=>{await createFile(canary+'-disabled.md');return recorder.snapshot().filter(r=>r.event==='FILE_OPERATION_RESULT').length;},
  waitForPublished:async(expected)=>{
   // Production Host schedules publication every 30s. Read-only observation of
   // the native catalog is independent of the renderer, never forces a flush.
   const started=Date.now();
   for(let i=0;i<450;i++){
    const reader=recorder.historyReader(),catalog=reader?.catalog();
    if(catalog){
     const segments=catalog.segments.filter(s=>s.runId===currentRun);
     const batches=segments.map(s=>reader.readSegment(s.id,catalog.revision));
     if(batches.every(Boolean)){
      const count=batches.flat().filter(r=>r.event==='FILE_OPERATION_RESULT').length;
      if(count===expected){
       const proof={count,segments:segments.length,elapsedMs:Date.now()-started};
       console.log(JSON.stringify({event:'P05A-native-published',...proof}));return proof;
      }
     }
    }
    await delay(100);
   }
   throw Error('P05A native scheduled publication did not confirm all expected file events');
  },
  closeBrowser,launch,screenshot,pass,ensureManaged:async()=>{
   await click('#workbench-nav-projects');
   for(let i=0;i<50;i++){if(await managedReady())return;await delay(100);}
   if((await startupFacts()).mode==='demo'){await click('.toolbar__mode');await click('[role="group"][aria-label="模式"] .toolbar__option:first-of-type');}
   await until(managedReady,'managed project ready after disabled restart');
  }});
 // Hold the actual Host response at the browser's response boundary. The
 // application, not the test, must cancel it on leaving the live page.
 await click('#workbench-nav-diagnostics');
 await p.send('Fetch.enable',{patterns:[{urlPattern:'*/api/diagnostics/read',requestStage:'Response'}]});
 try{
  await click('[data-diagnostic-tab=live]');
  const pending=await until(()=>p.pausedReads.find(r=>r.status===200&&r.networkId),'real pending diagnostic response');
  const started=Date.now(),before=p.apiRequests.filter(path=>path==='/api/diagnostics/read').length;
  await click('#workbench-nav-projects');await wait('!'+q(panel));
  const failed=await until(()=>p.failedReads.get(pending.networkId),'browser cancellation of held diagnostic response');
  assert.equal(failed.canceled,true);assert.equal(failed.error,'net::ERR_ABORTED');
  const elapsed=Date.now()-started;assert.ok(elapsed<5000,'abort must precede the existing 8-second transport timeout');
  await delay(3500);assert.equal(p.apiRequests.filter(path=>path==='/api/diagnostics/read').length,before);
  pass('P05A-B04',{scope:'actual Host 200 response held in Chrome CDP, real navigation aborts fetch before timeout, no additional starts',canceled:failed.canceled,error:failed.error,elapsedMs:elapsed,reads:before});
 }finally{await p.send('Fetch.disable');}
 await closeBrowser();await closeHost();
 assert.ok(existsSync(join(storeDir,'diagnostics-v1','owner-v1'))&&!existsSync(join(storeDir,'workspace.lock')));
 console.log('DIAG03C-BROWSER real managed Host native history pause resume filters privacy viewport PASS');
}catch(error){try{if(p)await screenshot('failure-state');}catch{}throw error;}
finally{
 writeFileSync(join(evidence,'assertions.json'),JSON.stringify({sha:process.env.GITHUB_SHA,scope:'production Shell real managed Host native Windows history isolated Chrome actual file creation',results},null,2));
 p?.ws.close();for(const child of children.reverse())await stop(child);
 await closeHost();rmSync(temp,{recursive:true,force:true});
}
