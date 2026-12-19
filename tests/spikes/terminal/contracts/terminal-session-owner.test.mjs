import assert from 'node:assert/strict';
import {test} from 'node:test';
import {canDeactivateTerminal,TERMINAL_EXECUTION_DEFAULT} from '../../../../packages/contracts/terminal.ts';
import {createSessionRegistry} from '../../../../plugins/terminal/host/session-registry.ts';

const load=()=>import('../../../../plugins/terminal/host/session-supervisor.ts');
const intent=(operationId='op-1')=>({projectId:'fixture-project',profileId:'cmd',operationId});
const reserve=(s,op='op-1')=>s.reserve('client-a','root-a',intent(op));
const read=(s,x)=>s.read('client-a',x.session.sessionId);
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){
  let resolve,reject;
  const promise=new Promise((a,b)=>{resolve=a;reject=b});
  return {promise,resolve,reject};
}
function clock(){
  const tasks=new Set();
  return {
    scheduleDeadline(fn){tasks.add(fn);return ()=>tasks.delete(fn)},
    fire(){for(const fn of [...tasks]){tasks.delete(fn);fn()}},
    get pending(){return tasks.size}
  };
}
async function fixture(acquire,limit=3){
  const {createSessionSupervisor}=await load();
  const timer=clock();
  const s=createSessionSupervisor({limits:{maxActive:limit,maxRecords:8},acquire,scheduleDeadline:timer.scheduleDeadline});
  return {s,timer};
}
const owned=release=>({status:'owned',owner:{release}});
const released={status:'released'};
const noResource={status:'not-acquired'};

test('T03BB-P01 original ledger still blocks deactivation while closing',()=>{
  const r=createSessionRegistry({maxActive:1,maxRecords:2});
  const a=reserve(r);r.seal();
  assert.equal(canDeactivateTerminal(r.activity()),false);
  assert.equal(r.advance(a.handle,{kind:'cleanupConfirmed',generation:a.session.generation}),null);
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});
test('T03BB-P02 internal reservation does not constitute authorization',()=>{
  const r=createSessionRegistry({maxActive:1,maxRecords:2});
  assert.equal(r.reserve('client-a','root-a',{...intent(),approved:true}).status,'invalid');
  assert.equal(reserve(r).session.phase,'pendingApproval');
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});
test('T03BB-R01 never-started close proves no acquisition; copied handles cannot act',async()=>{
  let calls=0;const {s,timer}=await fixture(()=>{calls++;return noResource});
  const a=reserve(s);
  assert.equal(Object.hasOwn(s,'confirmCleanup'),false);
  assert.equal(await s.start({...a.handle}),null);
  assert.deepEqual(await s.close({...a.handle}),{status:'unknown'});
  assert.equal(read(s,a).phase,'pendingApproval');
  assert.deepEqual(await s.close(a.handle),released);
  assert.equal(read(s,a).phase,'closed');
  assert.equal(await s.start(a.handle),null);
  assert.equal(calls,0);assert.equal(timer.pending,0);
});
test('T03BB-R02 one acquisition and one release; reentrant close shares completion',async()=>{
  let acquired=0,releases=0,reentrant;
  const gate=deferred();
  let s,a;
  ({s}=await fixture(()=>{acquired++;return owned(()=>{releases++;reentrant=s.close(a.handle);return gate.promise})}));
  a=reserve(s);
  assert.equal((await s.start(a.handle)).phase,'running');
  assert.equal(await s.start(a.handle),null);
  const first=s.close(a.handle),second=s.close(a.handle);
  assert.equal(first,second);assert.equal(read(s,a).phase,'closing');
  await tick();assert.equal(reentrant,first);assert.equal(releases,1);
  gate.resolve(released);
  assert.deepEqual(await first,released);
  assert.equal(read(s,a).phase,'closed');assert.equal(acquired,1);assert.equal(releases,1);
  assert.equal(s.close(a.handle),first);
});
test('T03BB-R03 close during pending acquisition releases late owner without running',async()=>{
  const pending=deferred();let calls=0,releases=0;
  const {s,timer}=await fixture(()=>{calls++;return pending.promise},1);
  const a=reserve(s),started=s.start(a.handle);
  await tick();assert.equal(calls,1);assert.equal(read(s,a).phase,'starting');
  const closing=s.close(a.handle);
  assert.equal(read(s,a).phase,'closing');
  assert.equal(reserve(s,'op-2').status,'capacity');
  pending.resolve(owned(()=>{releases++;assert.equal(read(s,a).phase,'closing');return released}));
  await started;assert.deepEqual(await closing,released);
  assert.equal(releases,1);assert.equal(read(s,a).phase,'closed');assert.equal(timer.pending,0);
  assert.equal(reserve(s,'op-2').status,'reserved');
});
test('T03BB-R04 deadline is not cleanup; late proof may release capacity without rewriting old result',async()=>{
  const gate=deferred();let releases=0;
  const {s,timer}=await fixture(()=>owned(()=>{releases++;return gate.promise}),1);
  const a=reserve(s);await s.start(a.handle);
  const close=s.close(a.handle);await tick();assert.equal(timer.pending,1);
  timer.fire();assert.deepEqual(await close,{status:'unconfirmed'});
  assert.equal(read(s,a).phase,'closing');assert.equal(read(s,a).faulted,true);
  assert.equal(canDeactivateTerminal(s.activity()),false);
  assert.equal(reserve(s,'op-2').status,'capacity');
  gate.resolve(released);await tick();
  assert.equal(read(s,a).phase,'failed');assert.equal(canDeactivateTerminal(s.activity()),true);
  assert.deepEqual(await s.close(a.handle),{status:'unconfirmed'});
  assert.equal(releases,1);assert.equal(timer.pending,0);
});
test('T03BB-R05 rejected acquisition is uncertain; explicit no-acquisition proof is distinct',async()=>{
  const {s}=await fixture(handle=>handle.generation===1?Promise.reject(Error('fixture uncertainty')):noResource);
  const a=reserve(s),b=reserve(s,'op-2');
  await s.start(a.handle);
  assert.deepEqual(await s.close(a.handle),{status:'unconfirmed'});
  assert.equal(read(s,a).phase,'closing');assert.equal(read(s,a).faulted,true);
  await s.start(b.handle);
  assert.equal(read(s,b).phase,'failed');assert.equal(read(s,b).faulted,true);
  assert.equal(s.activity().closing,1);
});
test('T03BB-R06 one rejected release does not block another; no implicit retries',async()=>{
  const calls=[];
  const {s,timer}=await fixture(handle=>owned(()=>{calls.push(handle.generation);if(handle.generation===1)throw Error('fixture failure');return released}));
  const a=reserve(s),b=reserve(s,'op-2');
  await Promise.all([s.start(a.handle),s.start(b.handle)]);
  const [x,y]=await Promise.all([s.close(a.handle),s.close(b.handle)]);
  assert.deepEqual(x,{status:'unconfirmed'});assert.deepEqual(y,released);
  assert.equal(read(s,a).phase,'closing');assert.equal(read(s,b).phase,'closed');
  await s.close(a.handle);assert.deepEqual(calls.sort(),[1,2]);assert.equal(timer.pending,0);
});
test('T03BB-R07 shutdown synchronously seals admission; shares bounded outcome for all owners',async()=>{
  const gate=deferred();let releases=0;
  const {s,timer}=await fixture(()=>owned(()=>{releases++;return gate.promise}));
  const a=reserve(s),b=reserve(s,'op-2');
  await s.start(a.handle);
  const first=s.shutdown(),second=s.shutdown();
  assert.equal(first,second);assert.equal(reserve(s,'op-3').status,'sealed');
  assert.equal(read(s,a).phase,'closing');assert.equal(await s.start(b.handle),null);
  await tick();assert.equal(read(s,b).phase,'closed');assert.equal(releases,1);
  timer.fire();assert.deepEqual(await first,{status:'unconfirmed'});
  assert.equal(read(s,a).phase,'closing');gate.resolve(released);await tick();
  assert.equal(read(s,a).phase,'failed');assert.equal(s.shutdown(),first);
});

test('T03BB-V01 close wins before queued acquisition invokes port',async()=>{
  let calls=0;const {s,timer}=await fixture(()=>{calls++;return noResource});
  const a=reserve(s),start=s.start(a.handle),close=s.close(a.handle);
  assert.equal(read(s,a).phase,'closing');
  await start;assert.deepEqual(await close,released);
  assert.equal(calls,0);assert.equal(read(s,a).phase,'closed');assert.equal(timer.pending,0);
});
test('T03BB-V02 late acquired owner after deadline is still released exactly once',async()=>{
  const pending=deferred();let releases=0;
  const {s,timer}=await fixture(()=>pending.promise,1);
  const a=reserve(s),start=s.start(a.handle);await tick();
  const close=s.close(a.handle);await tick();timer.fire();
  assert.deepEqual(await close,{status:'unconfirmed'});
  assert.equal(reserve(s,'op-2').status,'capacity');
  pending.resolve(owned(()=>{releases++;assert.equal(read(s,a).phase,'closing');return released}));
  await start;await tick();
  assert.equal(read(s,a).phase,'failed');assert.equal(releases,1);
  assert.deepEqual(await close,{status:'unconfirmed'});
});
test('T03BB-V03 malformed proof and accessor port never certify cleanup',async()=>{
  let reads=0;const {s,timer}=await fixture(handle=>handle.generation===1
    ? owned(()=>({get status(){reads++;return 'released'}}))
    : {status:'owned',owner:{get release(){reads++;return ()=>released}}});
  const a=reserve(s),b=reserve(s,'op-2');await Promise.all([s.start(a.handle),s.start(b.handle)]);
  for(const x of [a,b]){
    assert.deepEqual(await s.close(x.handle),{status:'unconfirmed'});
    assert.equal(read(s,x).phase,'closing');assert.equal(read(s,x).faulted,true);
  }
  assert.equal(reads,0);assert.equal(timer.pending,0);
});
test('T03BB-V04 a reused owner identity cannot acquire two independent sessions',async()=>{
  let releases=0;const result=owned(()=>{releases++;return released});
  const {s}=await fixture(()=>result);
  const a=reserve(s),b=reserve(s,'op-2');await s.start(a.handle);await s.start(b.handle);
  assert.equal(read(s,a).phase,'running');assert.equal(read(s,b).phase,'closing');
  assert.deepEqual(await s.close(b.handle),{status:'unconfirmed'});
  assert.deepEqual(await s.close(a.handle),released);assert.equal(releases,1);
  assert.equal(canDeactivateTerminal(s.activity()),false);
});
test('T03BB-V05 synchronous deadline and reentry retain shared result and cancel exactly once',async()=>{
  const {createSessionSupervisor}=await load();
  let s,a,observed,cancelled=0,releases=0;
  s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>owned(()=>{releases++;return released}),
    scheduleDeadline(fn){observed=s.close(a.handle);fn();return ()=>{cancelled++}}});
  a=reserve(s);await s.start(a.handle);
  const closing=s.close(a.handle);assert.deepEqual(await closing,{status:'unconfirmed'});await tick();
  assert.equal(observed,closing);assert.equal(cancelled,1);assert.equal(releases,1);
  assert.equal(read(s,a).phase,'failed');
});
test('T03BB-V06 deadline adapter failure still attempts release and retains honest outcome',async()=>{
  const {createSessionSupervisor}=await load();
  let releases=0;
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>owned(()=>{releases++;return released}),
    scheduleDeadline(){throw Error('fixture timer failure')}});
  const a=reserve(s);await s.start(a.handle);
  assert.deepEqual(await s.close(a.handle),{status:'unconfirmed'});await tick();
  assert.equal(releases,1);assert.equal(read(s,a).phase,'failed');
});
