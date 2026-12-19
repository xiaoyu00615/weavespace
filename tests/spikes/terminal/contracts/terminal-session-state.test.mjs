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

test('T03A-V01 exhaustive phase/event matrix matches independent oracle',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const p=createSessionState(generation);
  const s=transitionSession(p,event('approvalAccepted'));
  const r=transitionSession(s,event('workerReady'));
  const c=transitionSession(r,event('closeRequested'));
  const f=transitionSession(r,event('faultObserved'));
  const closed=transitionSession(c,event('cleanupConfirmed'));
  const failed=transitionSession(f,event('cleanupConfirmed'));
  const events=['approvalAccepted','workerReady','closeRequested','faultObserved','cleanupConfirmed'];
  const matrix=[
    [p,['starting',null,'closing','closing!',null]],
    [s,[null,'running','closing','closing!',null]],
    [r,[null,null,'closing','closing!',null]],
    [c,[null,null,'closing','closing!','closed']],
    [f,[null,null,'closing!','closing!','failed!']],
    [closed,[null,null,null,null,null]],
    [failed,[null,null,null,null,null]]
  ];
  let checked=0;
  for(const [state,expected] of matrix){
    for(let i=0;i<events.length;i++){
      const before=JSON.stringify(state);
      const next=transitionSession(state,event(events[i]));
      const actual=next===null?null:next.phase+(next.faulted?'!':'');
      assert.equal(actual,expected[i],state.phase+':'+events[i]);
      assert.equal(JSON.stringify(state),before);
      if(next){assert.equal(next.generation,generation);assert.ok(Object.isFrozen(next));}
      checked++;
    }
  }
  assert.equal(checked,35);
});
test('T03A-V02 malformed snapshots and accessor/hidden/foreign events fail without getters',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const valid=createSessionState(generation), close=event('closeRequested');
  let reads=0;
  const getterState={...valid,get phase(){reads++;return 'pendingApproval'}};
  const getterEvent={...close,get kind(){reads++;return 'closeRequested'}};
  // Define own descriptors explicitly: inherited frozen fields cannot be assigned.
  const foreignState=Object.create(valid,Object.getOwnPropertyDescriptors(valid));
  const foreignEvent=Object.create(close,Object.getOwnPropertyDescriptors(close));
  assert.equal(Object.getPrototypeOf(foreignState),valid);
  assert.equal(Object.getPrototypeOf(foreignEvent),close);
  assert.deepEqual({...foreignState},valid);
  assert.deepEqual({...foreignEvent},close);
  for(const invalid of [null,[],{},getterState,{...valid,phase:'unknown'},{...valid,faulted:1},{...valid,faulted:true},{...valid,generation:0},{...valid,projectId:'fake'},foreignState]){
    assert.equal(transitionSession(invalid,close),null);
  }
  for(const invalid of [getterEvent,Object.defineProperty({...close},'extra',{value:true}),{...close,[Symbol('extra')]:true},foreignEvent,{...close,kind:{toString(){reads++;return 'closeRequested'}}}]){
    assert.equal(transitionSession(valid,invalid),null);
  }
  assert.equal(reads,0);
  assert.equal(valid.phase,'pendingApproval');
});
test('T03A-V03 uncertain cleanup continues to block existing stop projection',async()=>{
  const {createSessionState,transitionSession}=await stateModule();
  const start=transitionSession(createSessionState(generation),event('approvalAccepted'));
  const running=transitionSession(start,event('workerReady'));
  const closing=transitionSession(running,event('faultObserved'));
  // Test projection only; actual counts are owned by future Host registry.
  for(const kind of ['timeout','workerExited','closeRequested','faultObserved']){
    const next=transitionSession(closing,event(kind))??closing;
    assert.equal(next.phase,'closing');
    assert.equal(canDeactivateTerminal({...idle,closing:1}),false);
  }
  const failed=transitionSession(closing,event('cleanupConfirmed'));
  assert.equal(failed.phase,'failed');
  assert.equal(canDeactivateTerminal(idle),true);
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});
