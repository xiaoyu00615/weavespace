// DOC-TOOLS-02C RED: real Shell + isolated Managed Host + Chrome native input.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {verifySharedEditorHistory} from './doc02c-shared-history.mjs';
import {verifyEditorLifecycle} from './doc02c-editor-lifecycle.mjs';
import {verifyDocumentTools} from './doc03b2-document-tools.mjs';
import {createNativeDiagnostics} from './doc02c-native-diagnostics.mjs';
import {verifyMixedResourcePanes} from './img03c-mixed-resource-panes.mjs';
import {verifyPanePresentation} from './img04-pane-presentation.mjs';
import {verifyResourceComparison} from './img05-resource-comparison.mjs';
import {verifyImagePresentation} from './img06-image-presentation.mjs';
import {verifyQuickComparison} from './img07a-quick-comparison.mjs';
import {verifyResourceLayoutRestore} from './img07b-layout-restore.mjs';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
assert.equal(url,'http://127.0.0.1:5178/');
assert.equal(port,9225);assert.ok(dir&&process.env.GITHUB_SHA);
const initial='first\r\nsecond\rthird\nlast 😀',typed='!';
const expected=initial+typed,normalized=initial.replace(/\r\n?/g,'\n');
const report={sha:process.env.GITHUB_SHA,scope:'actual managed Host/Chrome; synthetic fixture only',cases:[],edits:[],opens:0,saves:0,previewReads:[],externalImages:0};
const diagnostics=createNativeDiagnostics();report.diagnostics=diagnostics.report;
let ws,seq=0,layoutReload=null;const pending=new Map(),delay=ms=>new Promise(r=>setTimeout(r,ms));
async function http(path){const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});assert.ok(r.ok);return r.json();}
function send(method,params={}){
 return new Promise((resolve,reject)=>{
  const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);
  pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));
 });
}
async function ev(expression){const stack=new Error().stack;try{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}catch(error){diagnostics.evaluationFailed(stack,error);throw error;}}
async function wait(expr,label){try{for(let i=0;i<100;i++){if(await ev(expr))return;await delay(100);}throw Error('Precondition timeout: '+label);}catch(error){diagnostics.waitFailed(label);throw error;}}
const responses=new Map(),finished=new Set();
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 assert.equal(targets.length,1,'unique isolated Shell target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);resolve();};ws.onerror=()=>{clearTimeout(t);reject(Error('CDP connection failed'));};});
 ws.onclose=e=>diagnostics.socketClosed(e.code);
 ws.onmessage=e=>{
  const m=JSON.parse(e.data),p=pending.get(m.id);diagnostics.observe(m);
  if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
  if(layoutReload&&m.method==='Page.javascriptDialogOpening'){
   const scope=layoutReload,type=m.params.type;
   const allowed=type==='beforeunload'&&scope.evidence.dialogs.length===0;
   const item={type,accepted:false};scope.evidence.dialogs.push(item);
   if(!allowed)scope.error=Error('Unexpected IMG07BB reload dialog: '+type);
   scope.tasks.push(send('Page.handleJavaScriptDialog',{accept:allowed}).then(()=>{item.accepted=allowed;},error=>{scope.error=error;}));
  }
  if(layoutReload&&m.method==='Page.frameNavigated'&&!m.params.frame.parentId)layoutReload.frame();
  if(m.method==='Network.requestWillBeSent'){
   const q=m.params.request,path=new URL(q.url).pathname;
   if(path==='/api/readonly-preview'&&q.method==='POST'){const v=JSON.parse(q.postData);report.previewReads.push({id:m.params.requestId,projectId:v.projectId,path:v.path});}
   if(new URL(q.url).hostname==='example.invalid')report.externalImages++;
   if(path==='/api/open'&&q.method==='POST')report.opens++;
   if(path==='/api/save'&&q.method==='POST')report.saves++;
   if(path==='/api/edit'&&q.method==='POST'){
    let buffer=null;try{buffer=JSON.parse(q.postData).buffer;}catch{}
    report.edits.push({id:m.params.requestId,buffer});
   }
  }
  if(m.method==='Network.responseReceived')responses.set(m.params.requestId,m.params.response.status);
  if(m.method==='Network.loadingFinished')finished.add(m.params.requestId);
 };
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');
 const state=await(await fetch('http://127.0.0.1:5177/api/workspace/state',{signal:AbortSignal.timeout(5000)})).json();
 assert.equal(state.status,'APPLIED');assert.equal(state.workspaceMode,'multi');assert.equal(state.projects.length,2);
 await wait("!!window.__wsLifecycle && !!document.querySelector('.toolbar__mode')",'Shell mounted');
 const key=state.workspaceKey,savedAt=new Date().toISOString();
 const record={version:1,workspaceKey:key,savedAt,ui:{navCollapsed:false,navKey:'projects',treeCollapsed:false,auxCollapsed:true,auxTab:'ai',layout:'single',splitRatio:50,focusedPane:'primary'},activeProjectId:'project-a',expandedByProject:{'project-a':{}},tabs:[],panes:{primary:{tabIndex:null,mode:'editor'},secondary:{tabIndex:null,mode:'preview'}}};
 await ev('localStorage.setItem('+JSON.stringify('ws:workspace:v1:record:'+key)+','+JSON.stringify(JSON.stringify(record))+');localStorage.setItem("ws:workspace:v1:last",'+JSON.stringify(JSON.stringify({version:1,workspaceKey:key,savedAt}))+')');
 const origin=await ev('performance.timeOrigin');diagnostics.expectBoot(key,origin);await send('Page.reload',{ignoreCache:true});
 await wait('performance.timeOrigin!=='+origin+"&&window.__wsLifecycle?.()?.mode==='live'&&window.__wsLifecycle?.()?.workspaceKey==="+JSON.stringify(key),'live managed workspace');
 const find="Array.from(document.querySelectorAll('.tree__name')).find(e=>e.textContent.trim()==='README.md')";
 await wait('!!('+find+')','fixture tree entry');
 assert.equal(await ev('(()=>{const e='+find+';if(!e)return false;e.closest(".tree__row").click();return true})()'),true);
 await wait("document.querySelector('.editor__area')?.value==="+JSON.stringify(normalized),'fixture editor normalized value');
 assert.ok((await ev("document.querySelector('.editor__footer').textContent")).includes(initial.length+' 字符'),'authoritative pre-edit buffer includes CRLF');
 report.cases.push({id:'C04-PRE',ok:true,initialUnits:initial.length,domUnits:normalized.length});
 const baseline=report.edits.length;
 await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(e.value.length,e.value.length)})()");
 await send('Input.insertText',{text:typed});
 await wait("document.querySelector('.editor__area')?.value==="+JSON.stringify(normalized+typed)+"&&!!document.querySelector('.statusbar__dirty')",'native input and dirty state');
 for(let i=0;i<100&&!report.edits.slice(baseline).some(e=>responses.get(e.id)===200);i++)await delay(100);
 const applied=report.edits.slice(baseline).filter(e=>responses.get(e.id)===200);
 assert.ok(applied.length>0,'real Host edit acknowledgement required');
 assert.equal(report.saves,0,'no implicit save');
 report.cases.push({id:'C04-INPUT',ok:true,acknowledged:applied.length});
 const actual=applied.at(-1).buffer;
 assert.equal(typeof actual,'string','captured actual edit request buffer');
 report.cases.push({id:'C04-PRESERVE',ok:actual===expected,expected,actual});
 console.log(JSON.stringify(report.cases.at(-1)));
 assert.equal(actual,expected,'C04-PRESERVE: native append must preserve untouched CRLF/CR and Unicode');
 console.log('DOC02C C04 PASS');
 // Real keyDown/Up events; no test-only editing entry, no synthetic history.
 async function chord(key,modifiers){
  const code='Key'+key.toUpperCase(),windowsVirtualKeyCode=key.toUpperCase().charCodeAt(0);
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key,code,modifiers,windowsVirtualKeyCode,nativeVirtualKeyCode:windowsVirtualKeyCode});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers,windowsVirtualKeyCode,nativeVirtualKeyCode:windowsVirtualKeyCode});
 }
 async function checkHistory(id,key,modifiers,raw,dom){
  const start=report.edits.length;
  await chord(key,modifiers);
  await wait("document.querySelector('.editor__area')?.value==="+JSON.stringify(dom),id+' DOM buffer');
  for(let i=0;i<100&&!report.edits.slice(start).some(e=>responses.get(e.id)===200);i++)await delay(100);
  const submitted=report.edits.slice(start).filter(e=>responses.get(e.id)===200);
  assert.equal(submitted.length,1,id+' single acknowledged edit');
  assert.equal(submitted[0].buffer,raw,id+' exact raw buffer');
  const caret=await ev("(()=>{const e=document.querySelector('.editor__area');return [e.selectionStart,e.selectionEnd]})()");
  assert.deepEqual(caret,[dom.length,dom.length],id+' selection restored');
  assert.equal(report.saves,0,'no implicit save during history');
  report.cases.push({id,ok:true,caret,buffer:submitted[0].buffer});
  console.log(JSON.stringify(report.cases.at(-1)));
 }
 await checkHistory('C01-KEY-UNDO','z',2,initial,normalized);
 await checkHistory('C01-KEY-REDO','y',2,expected,normalized+typed);
 await checkHistory('C01-KEY-UNDO-AGAIN','z',2,initial,normalized);
 await checkHistory('C01-KEY-SHIFT-REDO','Z',10,expected,normalized+typed);
 console.log('DOC02C keyboard history PASS');
 await verifySharedEditorHistory({ev,wait,send,chord,report,responses,finished,initial,expected,normalized});
 await verifyEditorLifecycle({ev,wait,send,chord,report,responses,finished,initial,expected,normalized});
 await verifyDocumentTools({ev,wait,send,chord,report,responses,finished});
 await verifyMixedResourcePanes({ev,wait,send,chord,report,responses,finished});
 await verifyPanePresentation({ev,wait,report});
 await verifyResourceComparison({ev,wait,report,responses,finished});
 await verifyImagePresentation({ev,wait,send,report,responses,finished});
 await verifyQuickComparison({ev,wait,send,report,chord});
 // Only the intentional IMG07BB reload may accept a native beforeunload prompt.
 // Wait for a new main frame before evaluating JS; never disable the production guard.
 async function reloadLayout(workspaceKey,origin,waitForFresh){
  assert.equal(layoutReload,null);
  const dirtyTabs=await ev('window.__wsLifecycle().tabs.filter(t=>t.dirty).length');
  diagnostics.expectBoot(workspaceKey,origin);
  const evidence={dirtyTabs,dialogs:[],mainFrameNavigated:false};report.layoutReload=evidence;
  let timer;
  const frame=new Promise((resolve,reject)=>{
   timer=setTimeout(()=>reject(Error('IMG07BB main frame navigation timeout')),5000);
   layoutReload={evidence,tasks:[],error:null,frame:()=>{evidence.mainFrameNavigated=true;clearTimeout(timer);resolve();}};
  });
  try{
   await Promise.all([send('Page.reload',{ignoreCache:true}),frame]);
   await Promise.all(layoutReload.tasks);
   if(layoutReload.error)throw layoutReload.error;
   await waitForFresh();
   assert.ok(evidence.dialogs.every(item=>item.type==='beforeunload'&&item.accepted));
   console.log('IMG07BB reload evidence',JSON.stringify(evidence));
  }finally{clearTimeout(timer);layoutReload=null;}
 }
 await verifyResourceLayoutRestore({ev,wait,send,report,responses,finished,reloadLayout});
}catch(e){report.error=String(e);console.error(e);process.exitCode=1;await diagnostics.probe(ev,ws?.readyState===1);console.error('DOC02C read-only failure diagnostics',JSON.stringify(diagnostics.report));}
finally{
 report.edits=report.edits.map(e=>({...e,status:responses.get(e.id)??null}));
 writeFileSync(join(dir,'doc02c-native.json'),JSON.stringify(report,null,2));ws?.close();
}
