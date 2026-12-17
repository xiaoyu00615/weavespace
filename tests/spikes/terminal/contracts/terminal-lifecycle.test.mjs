import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {createTerminalApprovalGate} from '../../../../plugins/terminal/host/terminal-approval-gate.ts';
import {createTerminalClientLifetime} from '../../../../plugins/terminal/host/terminal-client-lifetime.ts';
import {createTerminalLocalApproval} from '../../../../plugins/terminal/host/terminal-local-approval.ts';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {createLocalHostExtensions,prepareLocalExtensionFactories} from '../../../../apps/server/src/local-host-extensions.ts';
const load=()=>import('../../../../plugins/terminal/host/terminal-lifecycle.ts');
const released=Object.freeze({status:'released'}),unconfirmed=Object.freeze({status:'unconfirmed'});
const rootIdentity='a'.repeat(64),canonicalRoot=resolve('fixture root');
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('fixture deadline');}
function timers(){
  const pending=new Set();
  return {pending,schedule:(ms,fn)=>{const t={ms,fn};pending.add(t);return ()=>pending.delete(t);},
    count:ms=>[...pending].filter(t=>t.ms===ms).length,
    fire(ms){const t=[...pending].find(t=>t.ms===ms);assert.ok(t,'missing timer '+ms);pending.delete(t);t.fn();return t.fn;}};
}
function fixture({answer=()=>true,release=()=>released}={}){
  let gate,disposed=false,eligible=true,acquires=0,releases=0;
  const clock=timers(),dialogs=[];
  const clients=createTerminalClientLifetime({maxClients:2,idleMs:1000,now:()=>1000,
    scheduleDeadline:()=>()=>{},revokeClient:key=>gate.revokeClient(key)});
  const context=key=>{
    const contextId=clients.resolveClientContext(key);
    return contextId&&eligible&&!disposed?{rootIdentity,contextId,executionAllowed:true}:null;
  };
  const confirmation=createTerminalLocalApproval({
    resolveDetails:key=>{const f=context(key);return f?{rootIdentity:f.rootIdentity,contextId:f.contextId,canonicalRoot}:null;},
    runConfirmation:(_script,_text,signal)=>{dialogs.push(signal);return answer(signal);}
  });
  const supervisor=createSessionSupervisor({limits:{maxActive:3,maxRecords:6},
    acquire:()=>{acquires++;return {status:'owned',owner:{release:()=>{releases++;return release();}}};},
    scheduleDeadline:()=>()=>{}});
  gate=createTerminalApprovalGate({supervisor,now:()=>1000,approvalTtlMs:1000,
    resolveContext:context,requestApproval:confirmation.requestApproval,scheduleApprovalDeadline:()=>()=>{}});
  const controller=new AbortController(),lease=clients.attach({signal:controller.signal,isLive:()=>true});
  assert.ok(lease);
  const opts={gate,clients,confirmation,isDisposed:()=>disposed,checkMs:100,checkTimeoutMs:500,shutdownMs:800,
    scheduleDeadline:clock.schedule};
  return {opts,gate,clients,confirmation,clock,dialogs,lease,get acquires(){return acquires;},get releases(){return releases;},
    dispose:()=>{disposed=true;},deny:()=>{eligible=false;},disconnect:()=>controller.abort(),
    begin:()=>gate.begin(lease.clientKey,{projectId:'p1',profileId:'cmd',operationId:'op1'}),
    read:id=>gate.read(lease.clientKey,id),async cleanup(){await clients.shutdown();await gate.shutdown();}};
}
test('T03DC2-P01 existing extension close isolates failure and invokes all owners once',async()=>{
  let a=0,b=0;
  const config=prepareLocalExtensionFactories(undefined,[
    {namespace:'terminal',create:()=>({handlePost:async()=>null,close:()=>{a++;throw Error('fixture');}})},
    {namespace:'other',create:()=>({handlePost:async()=>null,close:()=>{b++;}})}
  ]);
  const host=createLocalHostExtensions(config,{isDisposed:()=>false});
  const first=host.close();assert.equal(host.close(),first);
  await assert.rejects(first,/Local extension cleanup incomplete/);assert.deepEqual([a,b],[1,1]);
});
test('T03DC2-R01 periodic tick revokes running session after project permission loss without user operation',async()=>{
  const {createTerminalLifecycle}=await load(),f=fixture(),owner=createTerminalLifecycle(f.opts);
  try{
    assert.equal(owner.start(),true);assert.equal(f.clock.count(100),1);
    const a=f.begin().session;await until(()=>f.read(a.sessionId).phase==='running');
    f.deny();f.clock.fire(100);
    assert.equal(f.read(a.sessionId).phase,'closing');
    await until(()=>f.releases===1&&f.clock.count(100)===1);
    assert.ok(['closed','failed'].includes(f.read(a.sessionId).phase));
    assert.deepEqual(await owner.shutdown(),released);assert.equal(f.clock.pending.size,0);
  }finally{await owner.shutdown();await f.cleanup();}
});
test('T03DC2-R02 shutdown seals clients and gate, cancels pending dialog, waits actual transport settlement',async()=>{
  const {createTerminalLifecycle}=await load(),answer=deferred(),f=fixture({answer:()=>answer.promise});
  const owner=createTerminalLifecycle(f.opts);
  try{
    assert.equal(owner.start(),true);
    const a=f.begin().session;await until(()=>f.dialogs.length===1);
    const stop=owner.shutdown();assert.equal(owner.shutdown(),stop);
    assert.equal(f.dialogs[0].aborted,true);
    assert.equal(f.clients.heartbeat(f.lease),false);
    assert.equal(f.begin().status,'sealed');assert.equal(owner.start(),false);
    let settled=false;void stop.then(()=>{settled=true;});await tick();assert.equal(settled,false);
    answer.resolve(true);
    assert.deepEqual(await stop,released);assert.equal(f.acquires,0);assert.equal(f.clock.pending.size,0);
    assert.ok(['closed','failed'].includes(f.read(a.sessionId).phase));
  }finally{answer.resolve(false);await owner.shutdown();await f.cleanup();}
});
test('T03DC2-R03 no overlapping check; stalled cleanup triggers bounded terminal-only shutdown and sticky uncertainty',async()=>{
  const {createTerminalLifecycle}=await load(),wait=deferred(),f=fixture({release:()=>wait.promise});
  const owner=createTerminalLifecycle(f.opts);
  try{
    assert.equal(owner.start(),true);const a=f.begin().session;
    await until(()=>f.read(a.sessionId).phase==='running');
    f.deny();const stale=f.clock.fire(100);
    await until(()=>f.releases===1);
    stale();assert.equal(f.clock.count(100),0);assert.equal(f.clock.count(500),1);
    f.clock.fire(500);const stop=owner.shutdown();assert.equal(f.begin().status,'sealed');
    assert.equal(f.clock.count(800),1);f.clock.fire(800);
    assert.deepEqual(await stop,unconfirmed);assert.equal(f.clock.pending.size,0);
    wait.resolve(released);await tick();await tick();
    assert.deepEqual(await owner.shutdown(),unconfirmed);assert.equal(f.releases,1);
  }finally{wait.resolve(released);await owner.shutdown();await f.cleanup();}
});
test('T03DC2-R04 disposal and malformed or throwing periodic scheduler deny further admission',async()=>{
  const {createTerminalLifecycle}=await load();
  for(const mode of ['disposed','invalid','throw']){
    const f=fixture();
    const owner=createTerminalLifecycle({...f.opts,scheduleDeadline:(ms,fn)=>{
      if(ms===100&&mode==='invalid')return null;
      if(ms===100&&mode==='throw')throw Error('fixture');
      return f.clock.schedule(ms,fn);
    }});
    try{
      if(mode==='disposed'){assert.equal(owner.start(),true);f.dispose();f.clock.fire(100);}
      else assert.equal(owner.start(),false);
      assert.equal(f.begin().status,'sealed');
      assert.deepEqual(await owner.shutdown(),mode==='disposed'?released:unconfirmed);
      assert.equal(f.clock.pending.size,0);
    }finally{await owner.shutdown();await f.cleanup();}
  }
});
test('T03DC2-R05 unresolved confirmation deadline cannot be converted to successful release by late true',async()=>{
  const {createTerminalLifecycle}=await load(),answer=deferred(),f=fixture({answer:()=>answer.promise});
  const owner=createTerminalLifecycle(f.opts);
  try{
    assert.equal(owner.start(),true);f.begin();await until(()=>f.dialogs.length===1);
    const stop=owner.shutdown();assert.equal(f.dialogs[0].aborted,true);
    f.clock.fire(800);assert.deepEqual(await stop,unconfirmed);
    answer.resolve(true);await tick();await tick();
    assert.deepEqual(await owner.shutdown(),unconfirmed);assert.equal(f.acquires,0);
  }finally{answer.resolve(false);await owner.shutdown();await f.cleanup();}
});
test('T03DC2-R06 local owner seal retains outstanding dialog and rejects positive decision after seal',async()=>{
  const answer=deferred(),controller=new AbortController();
  const binding={rootIdentity,contextId:'context-a',clientKey:'client-a',projectId:'p1',profileId:'cmd',sessionId:'session-a',generation:1};
  const local=createTerminalLocalApproval({resolveDetails:()=>({rootIdentity,contextId:'context-a',canonicalRoot}),
    runConfirmation:()=>answer.promise});
  const pending=local.requestApproval(binding,controller.signal);
  try{
    const stop=local.shutdown();assert.equal(local.shutdown(),stop);
    assert.equal(await local.requestApproval(binding,new AbortController().signal),false);
    let settled=false;void stop.then(()=>{settled=true;});await tick();assert.equal(settled,false);
    answer.resolve(true);assert.equal(await pending,false);assert.deepEqual(await stop,released);
  }finally{answer.resolve(false);await pending;}
});
test('T03DC2-R07 malformed lifecycle ports and timing configuration rejected before scheduler or acquisition',async()=>{
  const {createTerminalLifecycle}=await load(),f=fixture();
  try{
    let reads=0;
    for(const raw of [{...f.opts,extra:true},{...f.opts,checkMs:0},{...f.opts,checkTimeoutMs:50},
      {...f.opts,shutdownMs:0},{...f.opts,clients:null},{...f.opts,get gate(){reads++;return f.gate;}}])
      assert.throws(()=>createTerminalLifecycle(raw));
    assert.equal(reads,0);assert.equal(f.clock.pending.size,0);assert.equal(f.acquires,0);
  }finally{await f.cleanup();}
});

test('T03DC2-V01 synchronous or reentrant timer registration cannot overlap checks or reopen owner',async()=>{
  const {createTerminalLifecycle}=await load(),f=fixture();
  let owner,starts=0,nested;
  owner=createTerminalLifecycle({...f.opts,scheduleDeadline:(ms,fn)=>{
    if(ms===100){starts++;nested=owner.start();fn();return ()=>{};}
    return f.clock.schedule(ms,fn);
  }});
  try{
    assert.equal(owner.start(),false);assert.equal(nested,false);assert.equal(starts,1);
    assert.equal(f.begin().status,'sealed');assert.deepEqual(await owner.shutdown(),unconfirmed);
    assert.equal(f.clock.pending.size,0);
  }finally{await owner.shutdown();await f.cleanup();}
});
test('T03DC2-V02 malformed check outcome seals owner; all shutdown ports still observed',async()=>{
  const {createTerminalLifecycle}=await load(),f=fixture(),calls=[];
  const owner=createTerminalLifecycle({...f.opts,
    clients:{...f.clients,sweep:()=>({status:'released',extra:true}),shutdown:()=>{calls.push('client');return f.clients.shutdown();}},
    gate:{...f.gate,refresh:()=>{calls.push('refresh');return f.gate.refresh();},shutdown:()=>{calls.push('gate');return f.gate.shutdown();}},
    confirmation:{...f.confirmation,shutdown:()=>{calls.push('confirmation');return f.confirmation.shutdown();}}
  });
  try{
    assert.equal(owner.start(),true);f.clock.fire(100);
    await until(()=>calls.includes('client'));
    assert.deepEqual(await owner.shutdown(),unconfirmed);
    assert.deepEqual(calls,['refresh','confirmation','gate','client']);
    assert.equal(f.begin().status,'sealed');assert.equal(f.clock.pending.size,0);
  }finally{await owner.shutdown();await f.cleanup();}
});
test('T03DC2-V03 existing Host close maps terminal unconfirmed to failure without skipping unrelated owner',async()=>{
  const {createTerminalLifecycle}=await load(),answer=deferred(),f=fixture({answer:()=>answer.promise});
  const owner=createTerminalLifecycle(f.opts);let other=0;
  const config=prepareLocalExtensionFactories(undefined,[
    {namespace:'terminal',create:()=>({handlePost:async()=>null,close:owner.close})},
    {namespace:'other',create:()=>({handlePost:async()=>null,close:()=>{other++;}})}
  ]);
  const host=createLocalHostExtensions(config,{isDisposed:()=>false});
  try{
    assert.equal(owner.start(),true);f.begin();await until(()=>f.dialogs.length===1);
    const closed=host.close(),assertion=assert.rejects(closed,/Local extension cleanup incomplete/);
    assert.equal(host.close(),closed);
    await until(()=>f.clock.count(800)===1);
    assert.equal(f.dialogs[0].aborted,true);assert.equal(other,1);
    f.clock.fire(800);await assertion;
    assert.equal(host.available('terminal'),false);
    assert.deepEqual(await owner.shutdown(),unconfirmed);
  }finally{answer.resolve(false);await owner.shutdown();await f.cleanup();}
});
test('T03DC2-V04 local owner shutdown during resolver callback prevents transport launch',async()=>{
  let local,stop,calls=0;
  const binding={rootIdentity,contextId:'context-a',clientKey:'client-a',projectId:'p1',profileId:'cmd',sessionId:'session-a',generation:1};
  local=createTerminalLocalApproval({resolveDetails:()=>{stop=local.shutdown();return {rootIdentity,contextId:'context-a',canonicalRoot};},
    runConfirmation:()=>{calls++;return true;}});
  assert.equal(await local.requestApproval(binding,new AbortController().signal),false);
  assert.equal(calls,0);assert.deepEqual(await stop,released);assert.equal(local.shutdown(),stop);
});
