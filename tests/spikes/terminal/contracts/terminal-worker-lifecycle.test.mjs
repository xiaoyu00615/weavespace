import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {canDeactivateTerminal,TERMINAL_EXECUTION_DEFAULT} from '../../../../packages/contracts/terminal.ts';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve};}
function clock(){
  const tasks=new Set();
  return {schedule(fn){tasks.add(fn);return ()=>tasks.delete(fn)},
    fire(){for(const fn of [...tasks]){tasks.delete(fn);fn()}},get pending(){return tasks.size}};
}
const released={status:'released'},empty={status:'not-acquired'};
const owned=release=>({status:'owned',owner:{release}});
const reserve=(s,operationId='op-1')=>s.reserve('client-a','root-a',{projectId:'fixture-project',profileId:'cmd',operationId});
const read=(s,a)=>s.read('client-a',a.session.sessionId);
const event=(a,kind)=>({sessionId:a.session.sessionId,generation:a.session.generation,kind});
function fixture(acquire,startup=false){
  const closeClock=clock(),startClock=clock();
  const s=createSessionSupervisor({limits:{maxActive:3,maxRecords:8},acquire,scheduleDeadline:closeClock.schedule,
    ...(startup?{scheduleStartupDeadline:startClock.schedule}:{})});
  return {s,closeClock,startClock};
}
test('T03CA-P01 legacy inert acquire and close still work',async()=>{
  let releases=0;const {s}=fixture(()=>owned(()=>{releases++;return released}));
  const a=reserve(s);assert.equal((await s.start(a.handle)).phase,'running');
  assert.deepEqual(await s.close(a.handle),released);assert.equal(releases,1);
  assert.equal(canDeactivateTerminal(s.activity()),true);
});
test('T03CA-P02 reserve alone never starts or grants execution',async()=>{
  let calls=0;const {s}=fixture(()=>{calls++;return empty});
  const a=reserve(s);assert.equal(a.session.phase,'pendingApproval');
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);assert.equal(calls,0);
  assert.equal(Object.hasOwn(s,'confirmCleanup'),false);
  assert.deepEqual(await s.close(a.handle),released);assert.equal(calls,0);
});
test('T03CA-R01 private scoped exit notification closes without claiming release',async()=>{
  let ctx,releases=0;const gate=deferred();
  const {s}=fixture((_h,c)=>{ctx=c;return owned(()=>{releases++;return gate.promise})});
  const a=reserve(s);await s.start(a.handle);
  assert.ok(ctx&&Object.isFrozen(ctx));assert.ok(ctx.signal instanceof AbortSignal);
  assert.equal(ctx.notify(event(a,'exited')),true);
  assert.equal(read(s,a).phase,'closing');assert.equal(read(s,a).faulted,false);
  assert.equal(ctx.notify(event(a,'exited')),false);
  await tick();assert.equal(releases,1);assert.equal(canDeactivateTerminal(s.activity()),false);
  gate.resolve(released);assert.deepEqual(await s.close(a.handle),released);
  assert.equal(read(s,a).phase,'closed');assert.equal(ctx.notify(event(a,'fault')),false);
});
test('T03CA-R02 wrong identity, malformed and unauthorized notification kinds are rejected',async()=>{
  const contexts=[];let reads=0;
  const {s}=fixture((_h,c)=>{contexts.push(c);return owned(()=>released)});
  const a=reserve(s),b=reserve(s,'op-2');await Promise.all([s.start(a.handle),s.start(b.handle)]);
  assert.equal(typeof contexts[0]?.notify,'function');
  const good=event(a,'exited');
  for(const bad of [null,{},event(b,'exited'),{...good,generation:a.session.generation+1},
    {...good,kind:'cleanupConfirmed'},{...good,kind:'workerReady'},{...good,pid:42},
    {...good,get kind(){reads++;return 'exited'}}]){
    assert.equal(contexts[0].notify(bad),false);
  }
  assert.equal(reads,0);assert.equal(read(s,a).phase,'running');assert.equal(read(s,b).phase,'running');
  assert.equal(contexts[0].notify(event(a,'fault')),true);
  assert.equal(contexts[0].notify(event(a,'fault')),false);
  assert.deepEqual(await s.close(a.handle),released);assert.equal(read(s,a).phase,'failed');
  assert.equal(read(s,b).phase,'running');await s.close(b.handle);
});
test('T03CA-R03 early exit before ownership readiness faults and releases late owner',async()=>{
  let ctx,releases=0;const gate=deferred();
  const {s}=fixture((_h,c)=>{ctx=c;return gate.promise});
  const a=reserve(s),started=s.start(a.handle);await tick();
  assert.equal(typeof ctx?.notify,'function');
  assert.equal(ctx.notify(event(a,'exited')),true);
  assert.equal(read(s,a).phase,'closing');assert.equal(read(s,a).faulted,true);
  gate.resolve(owned(()=>{releases++;assert.equal(read(s,a).phase,'closing');return released}));
  await started;assert.deepEqual(await s.close(a.handle),released);
  assert.equal(read(s,a).phase,'failed');assert.equal(releases,1);
});
test('T03CA-R04 fault while closing is retained but cannot settle release',async()=>{
  let ctx,releases=0;const gate=deferred();
  const {s}=fixture((_h,c)=>{ctx=c;return owned(()=>{releases++;return gate.promise})});
  const a=reserve(s);await s.start(a.handle);
  assert.equal(typeof ctx?.notify,'function');
  const first=s.close(a.handle);
  assert.equal(ctx.notify(event(a,'exited')),true);assert.equal(read(s,a).faulted,false);
  assert.equal(ctx.notify(event(a,'fault')),true);assert.equal(read(s,a).faulted,true);
  await tick();assert.equal(releases,1);assert.equal(read(s,a).phase,'closing');
  gate.resolve(released);assert.deepEqual(await first,released);assert.equal(read(s,a).phase,'failed');
});
test('T03CA-R05 pending acquire is cancelled synchronously after close publication',async()=>{
  let ctx,abortCount=0,observed;const gate=deferred();
  let s,a;
  ({s}=fixture((_h,c)=>{ctx=c;if(c)c.signal.addEventListener('abort',()=>{
    abortCount++;observed=s.close(a.handle);
  });return gate.promise}));
  a=reserve(s);const started=s.start(a.handle);await tick();
  assert.ok(ctx?.signal instanceof AbortSignal);
  const first=s.close(a.handle);
  assert.equal(ctx.signal.aborted,true);assert.equal(abortCount,1);assert.equal(observed,first);
  assert.equal(read(s,a).phase,'closing');assert.equal(canDeactivateTerminal(s.activity()),false);
  gate.resolve(empty);await started;assert.deepEqual(await first,released);
  assert.equal(read(s,a).phase,'failed');assert.equal(abortCount,1);
});
test('T03CA-R06 shutdown publishes shared result and aborts all started contexts synchronously',async()=>{
  const contexts=[],gates=[deferred(),deferred()];let s,observed;
  ({s}=fixture((h,c)=>{contexts.push(c);if(c)c.signal.addEventListener('abort',()=>{observed=s.shutdown()});return gates[h.generation-1].promise}));
  const a=reserve(s),b=reserve(s,'op-2');const starts=[s.start(a.handle),s.start(b.handle)];await tick();
  assert.ok(contexts.every(c=>c?.signal instanceof AbortSignal));
  const first=s.shutdown();assert.equal(observed,first);
  assert.ok(contexts.every(c=>c.signal.aborted));assert.equal(reserve(s,'op-3').status,'sealed');
  assert.equal(read(s,a).phase,'closing');assert.equal(read(s,b).phase,'closing');
  gates.forEach(g=>g.resolve(empty));await Promise.all(starts);
  assert.deepEqual(await first,released);assert.equal(s.shutdown(),first);
});
test('T03CA-R07 startup deadline aborts pending acquire and late proof remains observed',async()=>{
  let ctx,releases=0;const gate=deferred();
  const {s,startClock,closeClock}=fixture((_h,c)=>{ctx=c;return gate.promise},true);
  const a=reserve(s),started=s.start(a.handle);await tick();
  assert.equal(startClock.pending,1);startClock.fire();
  assert.equal(ctx.signal.aborted,true);assert.equal(read(s,a).phase,'closing');assert.equal(read(s,a).faulted,true);
  await tick();assert.equal(closeClock.pending,1);closeClock.fire();
  assert.deepEqual(await s.close(a.handle),{status:'unconfirmed'});assert.equal(canDeactivateTerminal(s.activity()),false);
  gate.resolve(owned(()=>{releases++;return released}));await started;await tick();
  assert.equal(read(s,a).phase,'failed');assert.equal(releases,1);assert.equal(startClock.pending,0);
});
test('T03CA-R08 synchronous startup expiry or scheduler failure never invokes acquire',async()=>{
  for(const scheduleStartupDeadline of [fn=>{fn();return ()=>{}},()=>{throw Error('fixture timer')},()=>null]){
    let calls=0;
    const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>{calls++;return empty},
      scheduleDeadline:clock().schedule,scheduleStartupDeadline});
    const a=reserve(s);await s.start(a.handle);
    assert.equal(calls,0);assert.deepEqual(await s.close(a.handle),released);
    assert.equal(read(s,a).phase,'failed');assert.equal(read(s,a).faulted,true);
  }
});

test('T03CA-V01 startup timer is cancelled on readiness; late callback is inert',async()=>{
  let callback,cancels=0,ctx;
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},
    acquire:(_h,c)=>{ctx=c;return owned(()=>released)},scheduleDeadline:clock().schedule,
    scheduleStartupDeadline(fn){callback=fn;return ()=>{cancels++;fn()}}});
  const a=reserve(s);assert.equal((await s.start(a.handle)).phase,'running');
  assert.equal(cancels,1);callback();assert.equal(read(s,a).phase,'running');
  assert.equal(ctx.signal.aborted,false);
  assert.deepEqual(await s.close(a.handle),released);
  assert.equal(cancels,1);assert.equal(ctx.signal.aborted,true);
});
test('T03CA-V02 synchronous acquire notification cannot publish running',async()=>{
  let a,ctx,releases=0;
  const {s,startClock}=fixture((_h,c)=>{
    ctx=c;assert.equal(c.notify(event(a,'exited')),true);
    assert.equal(c.signal.aborted,true);
    return owned(()=>{releases++;return released});
  },true);
  a=reserve(s);const result=await s.start(a.handle);
  assert.notEqual(result.phase,'running');assert.deepEqual(await s.close(a.handle),released);
  assert.equal(read(s,a).phase,'failed');assert.equal(releases,1);
  assert.equal(startClock.pending,0);assert.equal(ctx.notify(event(a,'exited')),false);
});
test('T03CA-V03 close reentry inside startup scheduling prevents acquisition',async()=>{
  let s,a,calls=0,cancels=0,close;
  s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>{calls++;return empty},
    scheduleDeadline:clock().schedule,scheduleStartupDeadline(fn){
      close=s.close(a.handle);return ()=>{cancels++;fn()};
    }});
  a=reserve(s);await s.start(a.handle);
  assert.deepEqual(await close,released);assert.equal(read(s,a).phase,'closed');
  assert.equal(calls,0);assert.equal(cancels,1);
});
test('T03CA-V04 cancellation does not certify rejected acquisition',async()=>{
  let ctx,reject;
  const {s,startClock}=fixture((_h,c)=>{ctx=c;return new Promise((_r,j)=>{reject=j})},true);
  const a=reserve(s),started=s.start(a.handle);await tick();
  const close=s.close(a.handle);assert.equal(ctx.signal.aborted,true);
  assert.equal(startClock.pending,0);reject(Error('fixture uncertain'));
  await started;assert.deepEqual(await close,{status:'unconfirmed'});
  assert.equal(read(s,a).phase,'closing');assert.equal(canDeactivateTerminal(s.activity()),false);
});
test('T03CA-V05 malformed optional scheduler configuration fails before any acquisition',()=>{
  let reads=0;
  const base={limits:{maxActive:1,maxRecords:2},acquire:()=>empty,scheduleDeadline:clock().schedule};
  for(const raw of [{...base,scheduleStartupDeadline:undefined},{...base,scheduleStartupDeadline:1},
    {...base,get scheduleStartupDeadline(){reads++;return ()=>()=>{}}},{...base,extra:true}]){
    assert.throws(()=>createSessionSupervisor(raw));
  }
  assert.equal(reads,0);
});
