import assert from 'node:assert/strict';
import {test} from 'node:test';
import {TERMINAL_EXECUTION_DEFAULT,canDeactivateTerminal,decodeTerminalCreateIntent} from '../../../../packages/contracts/terminal.ts';

const generation=7;
const stateModule=()=>import('../../../../plugins/terminal/host/session-state.ts');
const event=(kind,g=generation)=>({kind,generation:g});
const idle={state:'known',pendingApprovals:0,starting:0,running:0,closing:0};

test('T03A-P01 existing stop projection denies unknown and pending cleanup',()=>{
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
  assert.equal(canDeactivateTerminal(idle),true);
  assert.equal(canDeactivateTerminal({...idle,closing:1}),false);
  assert.equal(canDeactivateTerminal({state:'unknown'}),false);
});
test('T03A-P02 existing syntax is not authorization',()=>{
  const intent={projectId:'fixture-project',profileId:'cmd',operationId:'fixture-operation'};
  assert.deepEqual(decodeTerminalCreateIntent(intent),intent);
  assert.equal(decodeTerminalCreateIntent({...intent,approved:true}),null);
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});
test('T03A-R01 immutable valid generation and pending-only initialization',async()=>{
  const {createSessionState}=await stateModule();
  const s=createSessionState(generation);
  assert.deepEqual(s,{generation,phase:'pendingApproval',faulted:false});
  assert.ok(Object.isFrozen(s));
  for(const invalid of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'7',null,undefined]){
    assert.equal(createSessionState(invalid),null);
  }
});
test('T03A-R02 legal transition order; early readiness and cleanup rejected',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const s=createSessionState(generation);
  assert.equal(transitionSession(s,event('workerReady')),null);
  assert.equal(transitionSession(s,event('cleanupConfirmed')),null);
  const starting=transitionSession(s,event('approvalAccepted'));
  assert.equal(starting.phase,'starting');
  assert.equal(transitionSession(starting,event('approvalAccepted')),null);
  const running=transitionSession(starting,event('workerReady'));
  assert.equal(running.phase,'running');
  assert.ok(Object.isFrozen(running));
  assert.equal(s.phase,'pendingApproval');
  assert.equal(starting.phase,'starting');
  assert.equal(transitionSession(running,event('workerReady')),null);
});
test('T03A-R03 close from every live phase requires separate cleanup confirmation',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const pending=createSessionState(generation);
  const starting=transitionSession(pending,event('approvalAccepted'));
  const running=transitionSession(starting,event('workerReady'));
  for(const live of [pending,starting,running]){
    const closing=transitionSession(live,event('closeRequested'));
    assert.deepEqual(closing,{generation,phase:'closing',faulted:false});
    assert.deepEqual(transitionSession(closing,event('closeRequested')),closing);
    assert.equal(transitionSession(closing,event('workerReady')),null);
    assert.equal(transitionSession(closing,event('approvalAccepted')),null);
    assert.equal(transitionSession(closing,event('timeout')),null);
    const closed=transitionSession(closing,event('cleanupConfirmed'));
    assert.deepEqual(closed,{generation,phase:'closed',faulted:false});
    for(const kind of ['approvalAccepted','workerReady','closeRequested','faultObserved','cleanupConfirmed']){
      assert.equal(transitionSession(closed,event(kind)),null);
    }
  }
});
test('T03A-R04 fault intent never claims resources gone; cleanup is required',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const pending=createSessionState(generation);
  const starting=transitionSession(pending,event('approvalAccepted'));
  const running=transitionSession(starting,event('workerReady'));
  const closing=transitionSession(running,event('closeRequested'));
  for(const live of [pending,starting,running,closing]){
    const fault=transitionSession(live,event('faultObserved'));
    assert.deepEqual(fault,{generation,phase:'closing',faulted:true});
    assert.deepEqual(transitionSession(fault,event('faultObserved')),fault);
    assert.deepEqual(transitionSession(fault,event('closeRequested')),fault);
    const failed=transitionSession(fault,event('cleanupConfirmed'));
    assert.deepEqual(failed,{generation,phase:'failed',faulted:true});
    assert.equal(transitionSession(failed,event('workerReady')),null);
  }
});
test('T03A-R05 stale or malformed events cannot mutate active or closing state',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const pending=createSessionState(generation);
  const starting=transitionSession(pending,event('approvalAccepted'));
  const running=transitionSession(starting,event('workerReady'));
  const closing=transitionSession(running,event('closeRequested'));
  for(const state of [pending,starting,running,closing]){
    for(const kind of ['approvalAccepted','workerReady','closeRequested','faultObserved','cleanupConfirmed']){
      assert.equal(transitionSession(state,event(kind,generation-1)),null);
      assert.equal(transitionSession(state,event(kind,generation+1)),null);
    }
    for(const invalid of [null,{},[],{kind:'cleanupConfirmed'},event('unknown'),{kind:'closeRequested',generation:'7'},{kind:'closeRequested',generation,approved:true}]){
      assert.equal(transitionSession(state,invalid),null);
    }
  }
});
