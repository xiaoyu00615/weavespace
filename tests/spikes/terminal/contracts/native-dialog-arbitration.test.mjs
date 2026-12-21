import assert from 'node:assert/strict';
import {test} from 'node:test';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {approveCatalogOnWindows,APPROVAL_SCRIPT_SOURCE} from '../../../../apps/server/src/ai-catalog-approval.ts';
import {approveProviderSaveOnWindows,PROVIDER_SAVE_SCRIPT} from '../../../../apps/server/src/ai-provider-save-approval.ts';
import {approveProviderProbeOnWindows,PROBE_APPROVAL_SCRIPT} from '../../../../apps/server/src/ai-provider-probe-approval.ts';
import {runNativeConfirmation} from '../../../../apps/server/src/windows-native-confirmation.ts';
import {createWindowsFolderPicker,PICK_SCRIPT_SOURCE} from '../../../../apps/server/src/folder-picker/windows-powershell.ts';
import {createTerminalLocalApproval,TERMINAL_APPROVAL_SCRIPT} from '../../../../plugins/terminal/host/terminal-local-approval.ts';
import {attachAiModeTerminal} from '../../../../tools/dev/ai-mode-terminal.mjs';
import {randomUUID} from 'node:crypto';

const signal=()=>new AbortController().signal;
const binding={rootIdentity:'a'.repeat(64),contextId:'ctx',clientKey:'client',projectId:'project',profileId:'cmd',sessionId:'session',generation:1};
const root=process.platform==='win32'?'C:\\fixture':'/fixture';
const terminal=()=>createTerminalLocalApproval({resolveDetails:()=>({rootIdentity:binding.rootIdentity,contextId:binding.contextId,canonicalRoot:root})});
const v1=(s=signal())=>approveCatalogOnWindows([],s);
const save=(s=signal())=>approveProviderSaveOnWindows({migrateLegacy:false,catalog:{providers:[]},credentialOperations:[]},s);
const probe=(s=signal())=>approveProviderProbeOnWindows({operation:'probe',endpoint:'https://example.test/v1',providerId:'p',modelId:'m',credentialSource:'none'},s);
const pick=()=>createWindowsFolderPicker().pick({timeoutMs:3210});
const direct=(s=signal(),text='fixture',max=1024)=>runNativeConfirmation(PROBE_APPROVAL_SCRIPT,text,s,max);
const picked=Buffer.from('C:\\fixture','utf8').toString('base64');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const track=p=>{let settled=false,value;const done=Promise.resolve(p).then(v=>{settled=true;value=v;return v;});return {done,get settled(){return settled;},get value(){return value;}};};
async function denied(p,expected){
 const result=track(p);await flush();
 assert.equal(result.settled,true,'busy request must settle immediately, not queue or spawn');
 if(typeof expected==='string'&&expected==='picker')assert.equal(result.value.status,'unavailable');
 else assert.equal(result.value,expected);
}
async function fixture(fn){
 const old=cp.execFile,platform=Object.getOwnPropertyDescriptor(process,'platform'),systemRoot=process.env.SystemRoot;
 const calls=[];let onSpawn,throwBefore=false,throwWrite=false;
 Object.defineProperty(process,'platform',{...platform,value:'win32'});
 process.env.SystemRoot=systemRoot??'C:\\Windows';
 cp.execFile=(file,args,options,callback)=>{
  if(throwBefore){throwBefore=false;throw new TypeError('fixture synchronous pre-spawn failure');}
  const child=new EventEmitter();child.stdin=new EventEmitter();child.pid=10000+calls.length;
  const call={file,args,options,child,callback,closed:false,called:false,stdin:undefined,
   complete(error=null,stdout='APPROVED'){this.called=true;callback(error,stdout);},
   close(){this.closed=true;child.emit('close',0,null);}};
  calls.push(call);
  child.stdin.end=value=>{call.stdin=value;if(throwWrite){throwWrite=false;throw Error('fixture write after acquisition');}};
  const hook=onSpawn;onSpawn=undefined;hook?.();
  return child;
 };
 syncBuiltinESMExports();
 try{await fn({calls,get last(){return calls.at(-1);},onSpawn(fn){onSpawn=fn;},throwBefore(){throwBefore=true;},throwWrite(){throwWrite=true;}});}
 finally{
  // Release every fake child even when an assertion fails. No OS process was spawned.
  for(const c of calls){if(!c.called)c.complete(Object.assign(Error('fixture cleanup'),{code:1}),'');if(!c.closed)c.close();}
  await flush();cp.execFile=old;syncBuiltinESMExports();
  Object.defineProperty(process,'platform',platform);
  if(systemRoot===undefined)delete process.env.SystemRoot;else process.env.SystemRoot=systemRoot;
 }
}
function finish(c,stdout='APPROVED'){c.complete(null,stdout);c.close();}
function expectSpawn(f,n){assert.equal(f.calls.length,n,'exact native spawn count');}

test('P01 original consumers work individually; fixed scripts and exact local decision',()=>fixture(async f=>{
 const a=v1();expectSpawn(f,1);finish(f.last);assert.equal(await a,true);
 const b=save();expectSpawn(f,2);finish(f.last);assert.equal(await b,true);
 const c=probe();expectSpawn(f,3);finish(f.last);assert.equal(await c,true);
 const owner=terminal(),d=owner.requestApproval(binding,signal());expectSpawn(f,4);finish(f.last);assert.equal(await d,true);
 const e=pick();expectSpawn(f,5);finish(f.last,picked);assert.equal((await e).status,'picked');
 assert.deepEqual(await owner.shutdown(),{status:'released'});
}));

test('R01 V1/V2/Terminal exclusion in both ownership directions',()=>fixture(async f=>{
 const purposes=[{start:v1,deny:false},{start:save,deny:'approval-unavailable'},{start:()=>terminal().requestApproval(binding,signal()),deny:false}];
 for(const first of purposes){
  const n=f.calls.length,a=first.start();expectSpawn(f,n+1);
  for(const second of purposes.filter(p=>p!==first)){await denied(second.start(),second.deny);expectSpawn(f,n+1);}
  finish(f.last);assert.equal(await a,true);
 }
}));

test('R02 provider save and probe share exclusion and never queue',()=>fixture(async f=>{
 const a=save();expectSpawn(f,1);await denied(probe(),'approval-unavailable');expectSpawn(f,1);
 finish(f.last);assert.equal(await a,true);await flush();expectSpawn(f,1);
 const b=probe();expectSpawn(f,2);await denied(save(),'approval-unavailable');expectSpawn(f,2);finish(f.last);assert.equal(await b,true);
}));

test('R03 abort/timeout decision cannot release child before close; terminal shutdown waits',()=>fixture(async f=>{
 const abort=new AbortController(),a=save(abort.signal);const old=f.last;abort.abort();
 old.complete(Object.assign(Error('aborted'),{code:'ABORT_ERR'}),'');assert.equal(await a,false);
 await denied(v1(),false);expectSpawn(f,1);old.close();
 const b=probe();expectSpawn(f,2);f.last.complete(Object.assign(Error('timeout'),{killed:true}),'');assert.equal(await b,'approval-timeout');
 await denied(v1(),false);expectSpawn(f,2);f.last.close();
 const owner=terminal(),s=new AbortController(),pending=owner.requestApproval(binding,s.signal);
 const child=f.last;s.abort();child.complete(Object.assign(Error('aborted'),{code:'ABORT_ERR'}),'');
 const stopped=track(owner.shutdown());await flush();assert.equal(stopped.settled,false);
 await denied(save(),'approval-unavailable');expectSpawn(f,3);child.close();
 assert.equal(await pending,false);assert.deepEqual(await stopped.done,{status:'released'});
}));

test('R04 only owned close releases lease; stale callbacks do not release successor',()=>fixture(async f=>{
 const a=save(),first=f.last;first.complete(null,'APPROVED');assert.equal(await a,true);
 await denied(v1(),false);expectSpawn(f,1);first.close();
 const b=probe(),second=f.last;expectSpawn(f,2);first.close();first.complete(null,'APPROVED');
 await denied(save(),'approval-unavailable');expectSpawn(f,2);finish(second);assert.equal(await b,true);
 const c=v1();expectSpawn(f,3);finish(f.last);assert.equal(await c,true);
}));

test('R05 pre-acquisition throw releases; post-acquisition write fault retains until close',()=>fixture(async f=>{
 f.throwBefore();assert.equal(await direct(),'approval-unavailable');expectSpawn(f,0);
 f.throwWrite();const a=direct(),first=f.last;assert.equal(await a,'approval-unavailable');expectSpawn(f,1);
 await denied(v1(),false);expectSpawn(f,1);first.complete(Object.assign(Error('fixture failed'),{code:2}),'');first.close();
 const b=save();expectSpawn(f,2);finish(f.last);assert.equal(await b,true);
}));

test('R06 reserve before invoking executor; synchronous reentry denied',()=>fixture(async f=>{
 let nested;f.onSpawn(()=>{nested=v1();});
 const a=save();await denied(nested,false);expectSpawn(f,1);
 finish(f.last);assert.equal(await a,true);
 const b=direct();finish(f.last,'APPROVED ');assert.equal(await b,'approval-unavailable');
}));

test('R07 real picker entry shares exclusion in both directions and retains close proof',()=>fixture(async f=>{
 const a=save();await denied(pick(),'picker');expectSpawn(f,1);finish(f.last);assert.equal(await a,true);
 const b=pick(),child=f.last;expectSpawn(f,2);
 await denied(v1(),false);expectSpawn(f,2);child.complete(null,picked);assert.equal((await b).status,'picked');
 await denied(save(),'approval-unavailable');expectSpawn(f,2);child.close();
 const c=v1();expectSpawn(f,3);finish(f.last);assert.equal(await c,true);
}));

test('R08 terminal shutdown does not cancel unrelated native owner',()=>fixture(async f=>{
 const a=save(),child=f.last,owner=terminal();
 assert.deepEqual(await owner.shutdown(),{status:'released'});
 assert.equal(child.options.signal.aborted,false);expectSpawn(f,1);finish(child);assert.equal(await a,true);
 assert.equal(await owner.requestApproval(binding,signal()),false);expectSpawn(f,1);
}));

test('R09 timeout, byte bound, fixed scripts, exact output and return mapping compatibility',()=>fixture(async f=>{
 const a=v1(),first=f.last;assert.equal(first.options.timeout,120000);assert.equal(Buffer.from(first.args.at(-1),'base64').toString('utf16le'),APPROVAL_SCRIPT_SOURCE);finish(first,'APPROVED ');assert.equal(await a,false);
 const b=save(),second=f.last;assert.equal(second.options.timeout,60000);assert.equal(Buffer.from(second.args.at(-1),'base64').toString('utf16le'),PROVIDER_SAVE_SCRIPT);
 second.complete(Object.assign(Error('cancel'),{code:1}),'');second.close();assert.equal(await b,false);
 const c=probe(),third=f.last;assert.equal(third.options.timeout,60000);assert.equal(Buffer.from(third.args.at(-1),'base64').toString('utf16le'),PROBE_APPROVAL_SCRIPT);finish(third);assert.equal(await c,true);
 assert.equal(await direct(signal(),'汉',2),'approval-unavailable');expectSpawn(f,3);
 const owner=terminal(),d=owner.requestApproval(binding,signal());assert.equal(Buffer.from(f.last.args.at(-1),'base64').toString('utf16le'),TERMINAL_APPROVAL_SCRIPT);finish(f.last);assert.equal(await d,true);
 const e=pick();assert.equal(f.last.options.timeout,3210);assert.equal(f.last.args.at(-1),PICK_SCRIPT_SOURCE);f.last.complete(Object.assign(Error('cancel'),{code:1}),'');f.last.close();assert.equal((await e).status,'cancelled');
 for(const c of f.calls)assert.equal(c.options.shell,false);
}));

test('R10 parent IPC remains independent; native decision cannot answer parent nonce',()=>fixture(async f=>{
 const child=new EventEmitter();child.connected=true;const sent=[];child.send=(m,cb)=>{sent.push(m);cb?.(null);return true;};
 const lines=[],broker=attachAiModeTerminal(child,line=>lines.push(line)),id=randomUUID();
 try{
  child.emit('message',{type:'ws-ai-mode-request',id,remember:false});
  assert.ok(lines.some(l=>/\bTRUST [A-F0-9]{8}\b/.test(l)));
  const a=save();finish(f.last);assert.equal(await a,true);
  child.emit('message',{type:'ws-ai-mode-answer',id,approved:true});assert.equal(sent.length,0);
  assert.equal(broker.line('DENY'),true);assert.deepEqual(sent,[{type:'ws-ai-mode-answer',id,approved:false}]);
 }finally{broker.close();}
}));

// Append-only VERIFY: original P01/R01-R10 assertions remain byte-identical.
test('V01 close without decision fails closed and stale success cannot change it',()=>fixture(async f=>{
 const a=save(),old=f.last;old.close();assert.equal(await a,'approval-unavailable');
 const b=probe(),current=f.last;expectSpawn(f,2);old.complete(null,'APPROVED');
 await denied(v1(),false);expectSpawn(f,2);finish(current);assert.equal(await b,true);
}));
test('V02 terminal post-acquisition transport fault holds shutdown until actual close',()=>fixture(async f=>{
 const owner=terminal();f.throwWrite();const pending=owner.requestApproval(binding,signal()),child=f.last;
 const stopped=track(owner.shutdown());await flush();assert.equal(stopped.settled,false);
 await denied(save(),'approval-unavailable');expectSpawn(f,1);child.close();
 assert.equal(await pending,false);assert.deepEqual(await stopped.done,{status:'released'});
 const next=save();expectSpawn(f,2);finish(f.last);assert.equal(await next,true);
}));
test('V03 picker timeout cannot release occupied native lease before close',()=>fixture(async f=>{
 const a=pick(),child=f.last;child.complete(Object.assign(Error('timeout'),{killed:true}),'');
 assert.equal((await a).status,'timeout');await denied(save(),'approval-unavailable');expectSpawn(f,1);
 child.close();const b=save();expectSpawn(f,2);finish(f.last);assert.equal(await b,true);
}));

// T5 gate 4: parent-launcher prompt (stdin IPC) vs native terminal confirmation isolation.
const parentIpcFixture=fileURLToPath(new URL('../security/parent-ipc-child-fixture.mjs',import.meta.url));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,ms=15000){const end=Date.now()+ms;while(Date.now()<end){const hit=fn();if(hit)return hit;await wait(20);}assert.fail('fixture deadline');}
function forkPrompt(mode,dir){
 const out=join(dir,mode+'-'+randomUUID()+'.json');
 const child=cp.fork(parentIpcFixture,[mode,out],{execArgv:['--experimental-strip-types'],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
 const messages=[];child.on('message',m=>messages.push(m));
 const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
 return {child,out,messages,done};
}
function readOutcome(out){assert.ok(existsSync(out),'parent IPC child outcome missing');return JSON.parse(readFileSync(out,'utf8'));}
function fakePromptChild(){const child=new EventEmitter();child.connected=true;child.sent=[];child.send=(message,callback)=>{child.sent.push(message);callback?.(null);return true;};return child;}
function trustCode(lines){const line=lines.find(value=>/\bTRUST [A-F0-9]{8}\b/.test(value));assert.ok(line,'parent prompt must print a one-time code');return line.match(/\bTRUST ([A-F0-9]{8})\b/)[1];}
async function withTempDir(fn){const dir=mkdtempSync(join(tmpdir(),'ws-gate4-ipc-'));try{return await fn(dir);}finally{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});}}

test('T5G4-H01 Host parent prompt accepts only exact matching boolean answer and dismisses after settlement',()=>withTempDir(async dir=>{
 const c=forkPrompt('approve-after-junk',dir);
 try{
  const request=await waitFor(()=>c.messages.find(m=>m?.type==='ws-ai-mode-request'));
  assert.equal(request.remember,true);assert.match(request.id,/^[0-9a-f-]{36}$/);
  c.child.send({type:'ws-ai-mode-answer',id:randomUUID(),approved:true});
  c.child.send({type:'ws-ai-mode-answer',id:request.id,approved:'true'});
  c.child.send({type:'ws-ai-mode-answer',id:request.id});
  await wait(150);
  assert.equal(existsSync(c.out),false,'foreign or malformed answers must not settle');
  c.child.send({type:'ws-ai-mode-answer',id:request.id,approved:true});
  const exit=await c.done;assert.equal(exit.code,0);
  assert.deepEqual(readOutcome(c.out),{mode:'approve-after-junk',outcome:true});
  assert.ok(c.messages.some(m=>m?.type==='ws-ai-mode-dismiss'&&m.id===request.id),'Host must dismiss the parent prompt after settlement');
 }finally{try{c.child.kill();}catch{}}
}));

test('T5G4-H02 abort, parent disconnect and missing IPC fail closed',()=>withTempDir(async dir=>{
 const abort=forkPrompt('abort',dir);
 const request=await waitFor(()=>abort.messages.find(m=>m?.type==='ws-ai-mode-request'));
 await abort.done;
 assert.deepEqual(readOutcome(abort.out),{mode:'abort',outcome:false});
 assert.ok(abort.messages.some(m=>m?.type==='ws-ai-mode-dismiss'&&m.id===request.id));
 const disconnect=forkPrompt('disconnect',dir);
 await waitFor(()=>disconnect.messages.find(m=>m?.type==='ws-ai-mode-request'));
 await disconnect.done;
 assert.deepEqual(readOutcome(disconnect.out),{mode:'disconnect',outcome:'approval-unavailable'});
 const out=join(dir,'no-ipc.json');
 const noIpc=cp.spawnSync(process.execPath,['--experimental-strip-types',parentIpcFixture,'no-ipc',out],{encoding:'utf8',timeout:15000,windowsHide:true});
 assert.equal(noIpc.status,0);assert.deepEqual(JSON.parse(readFileSync(out,'utf8')),{mode:'no-ipc',outcome:'approval-unavailable'});
}));

test('T5G4-H03 two concurrent parent prompts have distinct ids and are answered independently',()=>withTempDir(async dir=>{
 const c=forkPrompt('concurrent',dir);
 try{
  await waitFor(()=>c.messages.filter(m=>m?.type==='ws-ai-mode-request').length===2);
  const requests=c.messages.filter(m=>m?.type==='ws-ai-mode-request');
  assert.notEqual(requests[0].id,requests[1].id);
  assert.equal(requests[0].remember,false);assert.equal(requests[1].remember,true);
  c.child.send({type:'ws-ai-mode-answer',id:requests[1].id,approved:false});
  c.child.send({type:'ws-ai-mode-answer',id:requests[0].id,approved:true});
  const exit=await c.done;assert.equal(exit.code,0);
  assert.deepEqual(readOutcome(c.out),{mode:'concurrent',first:true,second:false});
  assert.equal(c.messages.filter(m=>m?.type==='ws-ai-mode-dismiss').length,2);
 }finally{try{c.child.kill();}catch{}}
}));

test('T5G4-D01 pending parent prompt does not occupy the native dialog lease and its approval cannot settle a terminal dialog',()=>fixture(async f=>{
 const child=fakePromptChild();const lines=[];const broker=attachAiModeTerminal(child,line=>lines.push(line));
 const terminalPromise=terminal().requestApproval(binding,signal());const dialog=f.last;expectSpawn(f,1);
 try{
  const parentId=randomUUID();
  child.emit('message',{type:'ws-ai-mode-request',id:parentId,remember:false});
  const code=trustCode(lines);
  assert.equal(await broker.line('TRUST '+code),true);
  assert.deepEqual(child.sent,[{type:'ws-ai-mode-answer',id:parentId,approved:true}]);
  let settled=false;void terminalPromise.then(()=>{settled=true;});
  await flush();
  assert.equal(settled,false,'parent prompt approval must not settle the terminal dialog');
  await denied(v1(),false);expectSpawn(f,1);
  finish(dialog);assert.equal(await terminalPromise,true);
 }finally{broker.close();}
}));

test('T5G4-D02 native dialog close without decision denies terminal only; parent prompt stays pending until answered',()=>fixture(async f=>{
 const child=fakePromptChild();const lines=[];const broker=attachAiModeTerminal(child,line=>lines.push(line));
 const terminalPromise=terminal().requestApproval(binding,signal());const dialog=f.last;expectSpawn(f,1);
 try{
  const parentId=randomUUID();
  child.emit('message',{type:'ws-ai-mode-request',id:parentId,remember:false});
  const code=trustCode(lines);
  dialog.close();assert.equal(await terminalPromise,false);
  assert.equal(child.sent.length,0,'native close must not answer the parent prompt');
  assert.equal(broker.line('TRUST '+code),true);
  assert.deepEqual(child.sent,[{type:'ws-ai-mode-answer',id:parentId,approved:true}]);
  const allowed=terminal().requestApproval(binding,signal());expectSpawn(f,2);finish(f.last);assert.equal(await allowed,true);
  const free=v1();expectSpawn(f,3);finish(f.last);assert.equal(await free,true);
 }finally{broker.close();}
}));

test('T5G4-D03 parent prompt close acknowledgement denies only its own pending request and leaves native dialog live',()=>fixture(async f=>{
 const child=fakePromptChild();const lines=[];const broker=attachAiModeTerminal(child,line=>lines.push(line));
 try{
  const parentId=randomUUID();
  child.emit('message',{type:'ws-ai-mode-request',id:parentId,remember:false});trustCode(lines);
  const terminalPromise=terminal().requestApproval(binding,signal());const dialog=f.last;expectSpawn(f,1);
  broker.close();
  assert.deepEqual(child.sent,[{type:'ws-ai-mode-answer',id:parentId,approved:false}]);
  assert.equal(dialog.options.signal.aborted,false,'closing the parent broker must not abort the native dialog');
  const laterId=randomUUID();
  child.emit('message',{type:'ws-ai-mode-request',id:laterId,remember:false});
  assert.deepEqual(child.sent[1],{type:'ws-ai-mode-answer',id:laterId,approved:false},'closed broker denies later parent prompts immediately');
  finish(dialog);assert.equal(await terminalPromise,true);
 }finally{broker.close();}
}));
