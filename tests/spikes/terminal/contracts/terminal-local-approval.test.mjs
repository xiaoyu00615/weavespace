import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {createTerminalApprovalGate} from '../../../../plugins/terminal/host/terminal-approval-gate.ts';
import {APPROVAL_SCRIPT_SOURCE} from '../../../../apps/server/src/ai-catalog-approval.ts';
import {runProviderApproval} from '../../../../apps/server/src/ai-provider-native-approval.ts';

const load=()=>import('../../../../plugins/terminal/host/terminal-local-approval.ts');
const rootIdentity='a'.repeat(64),contextId='context-a',clientKey='client-a',projectId='project-a';
const binding=Object.freeze({rootIdentity,contextId,clientKey,projectId,profileId:'cmd',sessionId:'session-a',generation:1});
const details=Object.freeze({rootIdentity,contextId,canonicalRoot:resolve('fixture root')});
const released={status:'released'};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('fixture state deadline');}
test('T03DB2-P01 existing fixed Windows confirmation transport remains available',async()=>{
  assert.ok(APPROVAL_SCRIPT_SOURCE.includes('$form.CancelButton = $cancel'));
  assert.ok(APPROVAL_SCRIPT_SOURCE.includes('[Console]::In.ReadToEnd()'));
  const c=new AbortController();c.abort();
  assert.equal(await runProviderApproval(APPROVAL_SCRIPT_SOURCE,'fixture',c.signal,1024),false);
});
test('T03DB2-R01 fixed terminal script and private canonical path are separate; never executable interpolation',async()=>{
  const {createTerminalLocalApproval,TERMINAL_APPROVAL_SCRIPT}=await load();
  const calls=[],controller=new AbortController();
  const special=resolve("fixture $() ' quoted \u202e root");
  const local=createTerminalLocalApproval({resolveDetails:()=>({...details,canonicalRoot:special}),
    runConfirmation:(...args)=>{calls.push(args);return true;}});
  assert.equal(await local.requestApproval(binding,controller.signal),true);
  assert.equal(calls.length,1);
  const [script,text,signal,maxBytes]=calls[0];
  assert.equal(script,TERMINAL_APPROVAL_SCRIPT);
  assert.ok(script.includes('$form.CancelButton = $cancel'));
  assert.ok(script.includes('[Console]::In.ReadToEnd()'));
  assert.ok(script.includes('操作系统'));
  assert.ok(script.includes('沙箱'));
  assert.equal(script.includes(special),false);
  assert.equal(text.includes(special),false);
  assert.ok(text.includes('fixture $()'));
  assert.ok(text.includes('\\u202e'));
  assert.equal(text.includes(rootIdentity),false);
  assert.equal(text.includes(contextId),false);
  assert.equal(text.includes(clientKey),false);
  assert.equal(text.includes(binding.sessionId),false);
  assert.equal(signal,controller.signal);
  assert.ok(Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=131072);
});
test('T03DB2-R02 stale root/context, unsupported profile, malformed binding or invalid path do not open confirmation',async()=>{
  const {createTerminalLocalApproval}=await load();
  let calls=0,reads=0;
  for(const d of [null,{...details,rootIdentity:'b'.repeat(64)},{...details,contextId:'context-b'},
    {...details,canonicalRoot:'relative'},{...details,canonicalRoot:resolve('fixture')+'\0'},{...details,extra:true}]){
    const local=createTerminalLocalApproval({resolveDetails:()=>d,runConfirmation:()=>{calls++;return true;}});
    assert.equal(await local.requestApproval(binding,new AbortController().signal),false);
  }
  const local=createTerminalLocalApproval({resolveDetails:()=>details,runConfirmation:()=>{calls++;return true;}});
  for(const raw of [{...binding,profileId:'powershell-7'},{...binding,approved:true},
    {...binding,get profileId(){reads++;return 'cmd';}}]){
    assert.equal(await local.requestApproval(raw,new AbortController().signal),false);
  }
  assert.equal(calls,0);assert.equal(reads,0);
});
test('T03DB2-R03 exact true only; errors and late positive after abort or root change are denied',async()=>{
  const {createTerminalLocalApproval}=await load();
  for(const value of [false,'approval-timeout','approval-unavailable',{approved:true},null,Error('fixture failure')]){
    const local=createTerminalLocalApproval({resolveDetails:()=>details,runConfirmation:()=>{
      if(value instanceof Error)throw value;return value;
    }});
    assert.equal(await local.requestApproval(binding,new AbortController().signal),false);
  }
  for(const mode of ['abort','changed-root']){
    let live=details;
    const answer=deferred(),c=new AbortController();
    const local=createTerminalLocalApproval({resolveDetails:()=>live,runConfirmation:()=>answer.promise});
    const pending=local.requestApproval(binding,c.signal);
    if(mode==='abort')c.abort();else live={...details,rootIdentity:'b'.repeat(64)};
    answer.resolve(true);
    assert.equal(await pending,false);
  }
});
test('T03DB2-R04 one live native dialog per owner; aborted unresolved transport still blocks another',async()=>{
  const {createTerminalLocalApproval}=await load();
  const answer=deferred(),c=new AbortController();let calls=0;
  const local=createTerminalLocalApproval({resolveDetails:()=>details,runConfirmation:()=>{
    calls++;return calls===1?answer.promise:true;
  }});
  const first=local.requestApproval(binding,c.signal);
  const other={...binding,sessionId:'session-b',generation:2};
  assert.equal(await local.requestApproval(other,new AbortController().signal),false);
  c.abort();
  assert.equal(await local.requestApproval(other,new AbortController().signal),false);
  assert.equal(calls,1);
  answer.resolve(true);assert.equal(await first,false);
  assert.equal(await local.requestApproval(other,new AbortController().signal),true);
  assert.equal(calls,2);
});
test('T03DB2-R05 existing gate supplies one AbortSignal; close/revoke/expiry/shutdown cancel outstanding confirmation',async()=>{
  for(const mode of ['close','revoke','expiry','shutdown']){
    const answer=deferred();let signal,expire,calls=0;
    const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>{
      calls++;return {status:'owned',owner:{release:()=>released}};
    },scheduleDeadline:()=>()=>{}});
    const gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
      resolveContext:()=>({rootIdentity,contextId,executionAllowed:true}),
      requestApproval:(_binding,abortSignal)=>{signal=abortSignal;return answer.promise;},
      scheduleApprovalDeadline:(_ms,fn)=>{expire=fn;return ()=>{};}});
    try{
      const r=gate.begin(clientKey,{projectId,profileId:'cmd',operationId:'op'});
      const id=r.session.sessionId;
      assert.ok(signal instanceof AbortSignal);assert.equal(signal.aborted,false);
      let closed;
      if(mode==='close')closed=gate.close(clientKey,id);
      else if(mode==='revoke')closed=gate.revoke(clientKey,projectId);
      else if(mode==='expiry')expire();
      else closed=gate.shutdown();
      assert.equal(signal.aborted,true);
      answer.resolve(true);
      if(closed)assert.deepEqual(await closed,released);
      await until(()=>['closed','failed'].includes(gate.read(clientKey,id).phase));
      assert.equal(calls,0);
    }finally{answer.resolve(false);await gate.shutdown();}
  }
});
test('T03DB2-R06 integrated synthetic native confirmation cannot admit after close and remains single-flight until settled',async()=>{
  const {createTerminalLocalApproval}=await load();
  const answer=deferred();let calls=0,acquires=0,seenSignal;
  const local=createTerminalLocalApproval({resolveDetails:()=>details,runConfirmation:(_script,_text,signal)=>{
    calls++;seenSignal=signal;return answer.promise;
  }});
  const s=createSessionSupervisor({limits:{maxActive:2,maxRecords:4},acquire:()=>{
    acquires++;return {status:'owned',owner:{release:()=>released}};
  },scheduleDeadline:()=>()=>{}});
  const gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
    resolveContext:()=>({rootIdentity,contextId,executionAllowed:true}),requestApproval:local.requestApproval,
    scheduleApprovalDeadline:()=>()=>{}});
  try{
    const a=gate.begin(clientKey,{projectId,profileId:'cmd',operationId:'op1'});
    await until(()=>calls===1);
    assert.deepEqual(await gate.close(clientKey,a.session.sessionId),released);
    assert.equal(seenSignal.aborted,true);
    const b=gate.begin(clientKey,{projectId,profileId:'cmd',operationId:'op2'});
    await until(()=>['closed','failed'].includes(gate.read(clientKey,b.session.sessionId).phase));
    answer.resolve(true);await tick();await tick();
    assert.equal(acquires,0);assert.equal(calls,1);
  }finally{answer.resolve(false);await gate.shutdown();}
});

test('T03DB2-V01 pre-abort, oversized display and resolver reentry never launch another dialog',async()=>{
  const {createTerminalLocalApproval}=await load();
  let calls=0,resolves=0,local,nested;
  const c=new AbortController();c.abort();
  local=createTerminalLocalApproval({resolveDetails:(key,id)=>{
    resolves++;assert.equal(key,clientKey);assert.equal(id,projectId);
    nested=local.requestApproval(binding,new AbortController().signal);return details;
  },runConfirmation:()=>{calls++;return true;}});
  assert.equal(await local.requestApproval(binding,c.signal),false);assert.equal(resolves,0);
  assert.equal(await local.requestApproval(binding,new AbortController().signal),true);
  assert.equal(await nested,false);assert.equal(calls,1);
  const large=createTerminalLocalApproval({resolveDetails:()=>({...details,canonicalRoot:resolve('界'.repeat(6000))}),
    runConfirmation:()=>{calls++;return true;}});
  assert.equal(await large.requestApproval(binding,new AbortController().signal),false);assert.equal(calls,1);
});
test('T03DB2-V02 changed canonical path with same synthetic identity still denies; resolver exception frees slot',async()=>{
  const {createTerminalLocalApproval}=await load();
  let live=details,fail=true,calls=0;
  const answer=deferred();
  const local=createTerminalLocalApproval({resolveDetails:()=>{if(fail)throw Error('fixture');return live;},
    runConfirmation:()=>{calls++;return calls===1?answer.promise:true;}});
  assert.equal(await local.requestApproval(binding,new AbortController().signal),false);
  assert.equal(calls,0);fail=false;
  const pending=local.requestApproval(binding,new AbortController().signal);
  live={...details,canonicalRoot:resolve('different root')};answer.resolve(true);
  assert.equal(await pending,false);
  assert.equal(await local.requestApproval(binding,new AbortController().signal),true);
  assert.equal(calls,2);
});
