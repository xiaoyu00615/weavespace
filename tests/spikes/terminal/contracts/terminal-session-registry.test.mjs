import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TERMINAL_EXECUTION_DEFAULT,canDeactivateTerminal,decodeTerminalCreateIntent} from '../../../../packages/contracts/terminal.ts';
import {createSessionState,transitionSession} from '../../../../plugins/terminal/host/session-state.ts';

const module=()=>import('../../../../plugins/terminal/host/session-registry.ts');
const intent=(operationId='op-1',projectId='project-a',profileId='cmd')=>({operationId,projectId,profileId});
const reserve=(r,op='op-1',client='client-a',root='root-identity-a',project='project-a',profile='cmd')=>r.reserve(client,root,intent(op,project,profile));
const event=(s,kind)=>({kind,generation:s.generation});
const counts=(pendingApprovals=0,starting=0,running=0,closing=0)=>({state:'known',pendingApprovals,starting,running,closing});
async function registry(maxActive=3,maxRecords=8){
  const {createSessionRegistry}=await module();
  return createSessionRegistry({maxActive,maxRecords});
}

test('T03BA-P01 existing phase logic and stop projection remain authoritative pure contracts',()=>{
  const s=createSessionState(1);
  const closing=transitionSession(s,event(s,'closeRequested'));
  assert.equal(closing.phase,'closing');
  assert.equal(canDeactivateTerminal(counts(0,0,0,1)),false);
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});
test('T03BA-P02 intent syntax rejects renderer-supplied authority',()=>{
  assert.deepEqual(decodeTerminalCreateIntent(intent()),intent());
  assert.equal(decodeTerminalCreateIntent({...intent(),rootIdentity:'fake'}),null);
  assert.equal(decodeTerminalCreateIntent({...intent(),approved:true}),null);
});
test('T03BA-R01 unique session identity, generation and scoped read',async()=>{
  const r=await registry();
  const a=reserve(r),b=reserve(r,'op-2'),c=reserve(r,'op-1','client-b');
  for(const x of [a,b,c]){
    assert.equal(x.status,'reserved');assert.equal(x.session.phase,'pendingApproval');
    assert.ok(Object.isFrozen(x.session));assert.ok(Object.isFrozen(x.handle));
    assert.equal(typeof x.session.sessionId,'string');assert.ok(x.session.sessionId.length>0);
  }
  assert.equal(new Set([a,b,c].map(x=>x.session.sessionId)).size,3);
  assert.ok(a.session.generation<b.session.generation&&b.session.generation<c.session.generation);
  assert.deepEqual(r.read('client-a',a.session.sessionId),a.session);
  assert.equal(r.read('client-b',a.session.sessionId),null);
  assert.equal(r.read('client-a','missing'),null);
  assert.deepEqual(r.activity(),counts(3));
});
test('T03BA-R02 replay never issues new handle, changed project/profile/root conflicts',async()=>{
  const r=await registry();
  const a=reserve(r);
  const replay=reserve(r);
  assert.equal(replay.status,'replayed');assert.deepEqual(replay.session,a.session);
  assert.equal(Object.hasOwn(replay,'handle'),false);
  assert.equal(reserve(r,'op-1','client-a','root-identity-b').status,'conflict');
  assert.equal(reserve(r,'op-1','client-a','root-identity-a','project-b').status,'conflict');
  assert.equal(reserve(r,'op-1','client-a','root-identity-a','project-a','windows-powershell-5.1').status,'conflict');
  r.advance(a.handle,event(a.session,'closeRequested'));
  r.confirmCleanup(a.handle);
  const closed=reserve(r);
  assert.equal(closed.status,'replayed');assert.equal(closed.session.phase,'closed');
  assert.equal(Object.hasOwn(closed,'handle'),false);
  assert.deepEqual(r.activity(),counts());
});
test('T03BA-R03 foreign, forged and stale owner events cannot change another session',async()=>{
  const r=await registry(),other=await registry();
  const a=reserve(r),b=reserve(r,'op-2'),foreign=reserve(other);
  const approve=event(a.session,'approvalAccepted');
  assert.equal(r.advance({...a.handle},approve),null);
  assert.equal(r.advance(foreign.handle,approve),null);
  assert.equal(r.advance(b.handle,approve),null);
  assert.equal(r.advance(a.handle,{...approve,generation:a.session.generation+1}),null);
  assert.equal(r.advance(a.handle,event(a.session,'workerReady')),null);
  assert.equal(r.advance(a.handle,approve).phase,'starting');
  assert.equal(r.advance(a.handle,event(a.session,'workerReady')).phase,'running');
  assert.equal(r.read('client-a',b.session.sessionId).phase,'pendingApproval');
  assert.deepEqual(r.activity(),counts(1,0,1));
});
test('T03BA-R04 generic events cannot claim cleanup; trusted internal confirmation separated',async()=>{
  const r=await registry(),a=reserve(r);
  assert.equal(r.confirmCleanup(a.handle),null);
  assert.equal(r.advance(a.handle,event(a.session,'faultObserved')).phase,'closing');
  for(const kind of ['cleanupConfirmed','workerExited','timeout','workerReady']){
    assert.equal(r.advance(a.handle,event(a.session,kind)),null);
  }
  assert.equal(r.confirmCleanup({...a.handle}),null);
  assert.equal(canDeactivateTerminal(r.activity()),false);
  const terminal=r.confirmCleanup(a.handle);
  assert.equal(terminal.phase,'failed');assert.equal(terminal.faulted,true);
  assert.equal(r.confirmCleanup(a.handle),null);
  assert.equal(r.advance(a.handle,event(a.session,'approvalAccepted')),null);
  assert.equal(canDeactivateTerminal(r.activity()),true);
});
test('T03BA-R05 active cap and lifetime replay cap fail closed without eviction',async()=>{
  const r=await registry(1,2),a=reserve(r);
  assert.equal(reserve(r,'op-2').status,'capacity');
  assert.equal(reserve(r).status,'replayed');
  r.advance(a.handle,event(a.session,'closeRequested'));
  assert.equal(reserve(r,'op-2').status,'capacity');
  r.confirmCleanup(a.handle);
  const b=reserve(r,'op-2');assert.equal(b.status,'reserved');
  r.advance(b.handle,event(b.session,'closeRequested'));r.confirmCleanup(b.handle);
  assert.equal(reserve(r,'op-3').status,'capacity');
  assert.equal(reserve(r).session.phase,'closed');
  assert.deepEqual(r.activity(),counts());
});
test('T03BA-R06 seal closes admission without pretending resources are released',async()=>{
  const r=await registry(),a=reserve(r),b=reserve(r,'op-2'),c=reserve(r,'op-3');
  r.advance(b.handle,event(b.session,'approvalAccepted'));
  r.advance(c.handle,event(c.session,'approvalAccepted'));
  r.advance(c.handle,event(c.session,'workerReady'));
  r.seal();r.seal();
  assert.deepEqual(r.activity(),counts(0,0,0,3));
  assert.equal(reserve(r,'op-4').status,'sealed');
  assert.equal(reserve(r).status,'sealed');
  assert.equal(r.advance(a.handle,event(a.session,'approvalAccepted')),null);
  assert.equal(r.advance(c.handle,event(c.session,'faultObserved')).phase,'closing');
  for(const x of [a,b,c])assert.ok(r.confirmCleanup(x.handle));
  assert.deepEqual(r.activity(),counts());
  const snap=r.read('client-a',c.session.sessionId);
  assert.equal(snap.phase,'failed');
  assert.deepEqual(Object.keys(snap).sort(),['faulted','generation','operationId','phase','profileId','projectId','sessionId']);
  assert.ok(Object.isFrozen(snap));assert.ok(Object.isFrozen(r.activity()));
  assert.equal(a.session.phase,'pendingApproval');
});
test('T03BA-R07 invalid bounds and malformed input fail without reservation',async()=>{
  const {createSessionRegistry}=await module();
  for(const options of [{maxActive:0,maxRecords:3},{maxActive:4,maxRecords:3},{maxActive:1.1,maxRecords:3},{maxActive:1,maxRecords:Infinity}]){
    assert.throws(()=>createSessionRegistry(options));
  }
  const r=await registry();
  for(const raw of [null,{}, {...intent(),approved:true},{...intent(),executable:'cmd.exe'}]){
    assert.equal(r.reserve('client-a','root-identity-a',raw).status,'invalid');
  }
  assert.equal(r.reserve('','root-identity-a',intent()).status,'invalid');
  assert.equal(r.reserve('client-a','',intent()).status,'invalid');
  assert.deepEqual(r.activity(),counts());
  assert.equal(reserve(r).status,'reserved');
});

test('T03BA-V01 operation tuple isolation and replay reflects latest immutable state',async()=>{
  const r=await registry(),a=reserve(r,'b|c','a'),b=reserve(r,'c','a|b');
  assert.equal(a.status,'reserved');assert.equal(b.status,'reserved');
  assert.notEqual(a.session.sessionId,b.session.sessionId);
  const running=(()=>{r.advance(a.handle,event(a.session,'approvalAccepted'));return r.advance(a.handle,event(a.session,'workerReady'));})();
  const replay=reserve(r,'b|c','a');
  assert.equal(replay.status,'replayed');assert.deepEqual(replay.session,running);
  assert.equal(a.session.phase,'pendingApproval');assert.ok(Object.isFrozen(replay));
  assert.throws(()=>{replay.session.phase='closed'},TypeError);
  assert.equal(r.read('a',a.session.sessionId).phase,'running');
  assert.equal(r.read('a|b',a.session.sessionId),null);
  assert.deepEqual(r.activity(),counts(1,0,1));
});
test('T03BA-V02 exact bounded inputs and event copy reject malformed data without getters',async()=>{
  const {createSessionRegistry,MAX_SESSION_LEDGER_RECORDS}=await module();
  let reads=0;
  for(const options of [null,{}, {maxActive:1,maxRecords:MAX_SESSION_LEDGER_RECORDS+1},{maxActive:1,maxRecords:2,extra:true},{get maxActive(){reads++;return 1},maxRecords:2}]){
    assert.throws(()=>createSessionRegistry(options));
  }
  const r=await registry(),a=reserve(r);
  for(const value of ['x'.repeat(257),' x','x/y','x\\y','x:y','x\u0000y',1,{}]){
    assert.equal(r.reserve(value,'root-a',intent('op-2')).status,'invalid');
    assert.equal(r.reserve('client-a',value,intent('op-2')).status,'invalid');
  }
  assert.equal(r.reserve('client-a','root-a',{...intent('op-2'),get projectId(){reads++;return 'project-a'}}).status,'invalid');
  assert.equal(r.advance(a.handle,{...event(a.session,'approvalAccepted'),get kind(){reads++;return 'approvalAccepted'}}),null);
  assert.equal(r.advance(a.handle,{...event(a.session,'approvalAccepted'),extra:true}),null);
  assert.equal(reads,0);
  assert.deepEqual(r.activity(),counts(1));
  assert.equal(reserve(r,'op-2').status,'reserved');
});
test('T03BA-V03 sealed ledger preserves terminal history and closing fault without resurrection',async()=>{
  const r=await registry(),a=reserve(r),b=reserve(r,'op-2');
  r.advance(a.handle,event(a.session,'closeRequested'));
  r.confirmCleanup(a.handle);
  r.advance(b.handle,event(b.session,'faultObserved'));
  r.seal();
  assert.equal(r.read('client-a',a.session.sessionId).phase,'closed');
  assert.equal(r.read('client-a',b.session.sessionId).faulted,true);
  assert.deepEqual(r.activity(),counts(0,0,0,1));
  assert.equal(r.advance(b.handle,event(b.session,'cleanupConfirmed')),null);
  assert.equal(r.confirmCleanup(b.handle).phase,'failed');
  assert.equal(r.reserve('client-a','root-identity-a',intent()).status,'sealed');
  assert.deepEqual(r.activity(),counts());
});
test('T03BA-V04 reentrant validation cannot reserve after irreversible seal',async()=>{
  const r=await registry();
  const raw=new Proxy(intent(),{getOwnPropertyDescriptor(target,key){r.seal();return Reflect.getOwnPropertyDescriptor(target,key)}});
  assert.equal(r.reserve('client-a','root-a',raw).status,'sealed');
  assert.deepEqual(r.activity(),counts());
  assert.equal(reserve(r).status,'sealed');
});
