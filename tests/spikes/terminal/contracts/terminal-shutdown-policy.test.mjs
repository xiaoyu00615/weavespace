import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';

const load=()=>import('../../../../plugins/terminal/host/terminal-shutdown-policy.ts');
const lifecycleLoad=()=>import('../../../../plugins/terminal/host/terminal-lifecycle.ts');
const released=Object.freeze({status:'released'});
const unconfirmed=Object.freeze({status:'unconfirmed'});
const unconfirmedDiagnostic=Object.freeze({status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'});

function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('fixture deadline');}
function timers(){
  const pending=new Set();
  return {pending,schedule:(ms,fn)=>{const t={ms,fn};pending.add(t);return ()=>pending.delete(t);},
    count:ms=>[...pending].filter(t=>t.ms===ms).length,
    fire(ms){const t=[...pending].find(t=>t.ms===ms);assert.ok(t,'missing timer '+ms);pending.delete(t);t.fn();return t.fn;}};
}
async function exitTrap(run){
  const original=process.exit;let calls=0;
  process.exit=()=>{calls++;};
  try{await run();}finally{process.exit=original;}
  assert.equal(calls,0,'shutdown policy must never call process.exit');
}
function options(shutdown,clock,ms=50){return {shutdown,shutdownMs:ms,scheduleDeadline:clock.schedule};}
function lifecyclePorts(clientShutdownResult=released){
  const fn=()=>{};
  return {
    gate:{begin:fn,read:fn,canUse:fn,operate:fn,refresh:fn,close:fn,revoke:fn,revokeClient:fn,
      shutdown:()=>Promise.resolve(released)},
    clients:{attach:fn,heartbeat:fn,resolveClientContext:fn,invalidate:fn,sweep:fn,
      shutdown:()=>Promise.resolve(clientShutdownResult)},
    confirmation:{requestApproval:fn,shutdown:()=>Promise.resolve(released)}
  };
}

test('T5-03-F01 released shutdown returns released, fixed diagnostic and cancels its bound',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  await exitTrap(async()=>{
    const clock=timers();let calls=0,unrelated=0;
    const policy=createTerminalShutdownPolicy(options(()=>{calls++;return Promise.resolve(released);},clock));
    assert.equal(policy.status(),'ready');
    assert.deepEqual(policy.diagnostic(),{status:'ready',restartRequired:false});
    const first=policy.shutdown();
    assert.equal(policy.status(),'closing');
    const result=await first;
    assert.deepEqual(result,released);
    assert.deepEqual(Object.keys(result),['status']);
    assert.equal(Object.isFrozen(result),true);
    assert.equal(policy.status(),'released');
    assert.deepEqual(policy.diagnostic(),{status:'released',restartRequired:false});
    assert.equal(Object.isFrozen(policy.diagnostic()),true);
    assert.equal(calls,1);
    assert.equal(unrelated,0);
    assert.equal(clock.pending.size,0);
    assert.equal(policy.shutdown(),first);
    await policy.close();
    assert.equal(calls,1);
    assert.equal(policy.status(),'released');
  });
});

test('T5-03-F02 admission seals synchronously before owner shutdown; reentrant shutdown shares one promise',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  const clock=timers();let policy,seen,nested,calls=0,inside;
  policy=createTerminalShutdownPolicy(options(()=>{
    calls++;seen=policy.status();inside=policy.diagnostic();nested=policy.shutdown();
    return Promise.resolve(released);
  },clock));
  const first=policy.shutdown();
  assert.equal(seen,'closing');
  assert.deepEqual(inside,{status:'closing',restartRequired:false});
  assert.equal(nested,first);
  assert.deepEqual(await first,released);
  assert.equal(calls,1);
  assert.equal(policy.status(),'released');
  assert.equal(clock.pending.size,0);
});

test('T5-03-F03 unconfirmed, malformed or throwing owner outcomes fail closed with fixed restart diagnostic',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  const getter={};Object.defineProperty(getter,'status',{enumerable:true,get(){throw Error('getter must not run');}});
  const cases=[
    ['unconfirmed',()=>Promise.resolve(unconfirmed)],
    ['extra',()=>Promise.resolve({status:'released',extra:true})],
    ['wrong-status',()=>Promise.resolve({status:'ok'})],
    ['boolean',()=>Promise.resolve(true)],
    ['undefined',()=>Promise.resolve(undefined)],
    ['getter',()=>Promise.resolve(getter)],
    ['reject',()=>Promise.reject(Error('fixture'))],
    ['throw',()=>{throw Error('fixture');}]
  ];
  await exitTrap(async()=>{
    for(const [name,shutdown] of cases){
      const clock=timers();
      const policy=createTerminalShutdownPolicy(options(shutdown,clock,500));
      const result=await policy.shutdown();
      assert.deepEqual(result,unconfirmed,name);
      assert.deepEqual(Object.keys(result),['status'],name);
      assert.equal(Object.isFrozen(result),true,name);
      assert.equal(policy.status(),'unconfirmed',name);
      const diagnostic=policy.diagnostic();
      assert.deepEqual(diagnostic,unconfirmedDiagnostic,name);
      assert.deepEqual(Object.keys(diagnostic),['status','restartRequired','code'],name);
      assert.equal(Object.isFrozen(diagnostic),true,name);
      await assert.rejects(()=>policy.close(),/cleanup incomplete/i,name);
      assert.equal(clock.pending.size,0,name);
    }
  });
});

test('T5-03-F04 bound expiry reports unconfirmed and a late release cannot upgrade the diagnosis',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  await exitTrap(async()=>{
    const clock=timers(),wait=deferred();
    const policy=createTerminalShutdownPolicy(options(()=>wait.promise,clock,50));
    const first=policy.shutdown();
    assert.equal(clock.count(50),1);
    clock.fire(50);
    assert.deepEqual(await first,unconfirmed);
    assert.equal(policy.status(),'unconfirmed');
    assert.deepEqual(policy.diagnostic(),unconfirmedDiagnostic);
    assert.equal(clock.pending.size,0);
    wait.resolve(released);await tick();await tick();
    assert.deepEqual(await policy.shutdown(),unconfirmed);
    assert.deepEqual(policy.diagnostic(),unconfirmedDiagnostic);
    assert.equal(policy.status(),'unconfirmed');
  });
});

test('T5-03-F05 invalid or synchronous deadline scheduler fails closed after owner shutdown starts',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  await exitTrap(async()=>{
    for(const mode of ['null','throw','early']){
      let calls=0;
      const policy=createTerminalShutdownPolicy({shutdown:()=>{calls++;return Promise.resolve(released);},
        shutdownMs:50,scheduleDeadline:(ms,fn)=>{
          if(mode==='null')return null;
          if(mode==='throw')throw Error('fixture');
          fn();return ()=>{};
        }});
      const result=await policy.shutdown();
      assert.deepEqual(result,unconfirmed,mode);
      assert.deepEqual(policy.diagnostic(),unconfirmedDiagnostic,mode);
      assert.equal(calls,1,mode);
    }
  });
});

test('T5-03-F06 malformed policy options rejected before owner shutdown or getter access',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  const clock=timers();let reads=0,calls=0;
  const good=()=>{calls++;return Promise.resolve(released);};
  const base=()=>({shutdown:good,shutdownMs:50,scheduleDeadline:clock.schedule});
  const getter={};Object.defineProperty(getter,'shutdown',{enumerable:true,get(){reads++;return good;}});
  for(const raw of [
    {...base(),shutdown:null},{...base(),shutdown:true},{...base(),shutdown:{}},
    {...base(),lifecycle:getter},{shutdown:getter,shutdownMs:50,scheduleDeadline:clock.schedule},
    {...base(),shutdownMs:0},{...base(),shutdownMs:-1},{...base(),shutdownMs:1.5},
    {...base(),shutdownMs:120001},{...base(),shutdownMs:NaN},{...base(),shutdownMs:'50'},
    {...base(),scheduleDeadline:null},{...base(),extra:true},null,undefined,
    {...base(),get shutdown(){reads++;return good;}}
  ]) assert.throws(()=>createTerminalShutdownPolicy(raw));
  assert.equal(reads,0);
  assert.equal(calls,0);
  assert.equal(clock.pending.size,0);
});

test('T5-03-F07 real terminal lifecycle composition preserves released proof and maps unconfirmed to restartRequired',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  const {createTerminalLifecycle}=await lifecycleLoad();
  await exitTrap(async()=>{
    for(const outcome of [released,unconfirmed]){
      const clock=timers();
      const lifecycle=createTerminalLifecycle({...lifecyclePorts(outcome),isDisposed:()=>false,
        checkMs:100,checkTimeoutMs:500,shutdownMs:800,scheduleDeadline:clock.schedule});
      const policy=createTerminalShutdownPolicy(options(lifecycle.shutdown,clock,900));
      const result=await policy.shutdown();
      assert.deepEqual(result,outcome.status==='released'?released:unconfirmed);
      assert.equal(policy.status(),outcome.status==='released'?'released':'unconfirmed');
      assert.deepEqual(policy.diagnostic(),outcome.status==='released'
        ?{status:'released',restartRequired:false}:unconfirmedDiagnostic);
      assert.equal(clock.pending.size,0);
      if(outcome.status==='released')await policy.close();
      else await assert.rejects(()=>policy.close(),/cleanup incomplete/i);
    }
  });
});

test('T5-03-F08 generic Host close rejects unconfirmed terminal cleanup and still closes unrelated extension',async()=>{
  const {createTerminalShutdownPolicy}=await load();
  const {prepareLocalExtensionFactories,createLocalHostExtensions}=await import('../../../../apps/server/src/local-host-extensions.ts');
  await exitTrap(async()=>{
    const clock=timers();let other=0,owner=0;
    const policy=createTerminalShutdownPolicy(options(()=>{owner++;return Promise.resolve(unconfirmed);},clock,400));
    const config=prepareLocalExtensionFactories(undefined,[
      {namespace:'terminal',create:()=>({handlePost:async()=>null,close:policy.close})},
      {namespace:'other',create:()=>({handlePost:async()=>null,close:()=>{other++;}})}
    ]);
    const host=createLocalHostExtensions(config,{isDisposed:()=>false});
    const closing=host.close();
    assert.equal(host.close(),closing);
    await assert.rejects(closing,/Local extension cleanup incomplete/);
    assert.equal(owner,1);
    assert.equal(other,1);
    assert.equal(host.available('terminal'),false);
    assert.deepEqual(policy.diagnostic(),unconfirmedDiagnostic);
    assert.equal(clock.pending.size,0);
  });
});
