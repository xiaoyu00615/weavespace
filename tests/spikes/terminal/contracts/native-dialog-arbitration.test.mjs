import assert from 'node:assert/strict';
import {test} from 'node:test';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {EventEmitter} from 'node:events';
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
