import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';

const load=()=>import('../../../../plugins/terminal/host/terminal-approval-gate.ts');
const intent=(operationId='op1')=>({projectId:'project-a',profileId:'cmd',operationId});
const client='client-a',root='root-a',context='context-a';
const released=Object.freeze({status:'released'});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};}
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('inert approval state not reached');}
async function fixture(){
  const {createTerminalApprovalGate}=await load();
  let at=1000,acquires=0,releases=0,resolves=0;
  let facts={rootIdentity:root,contextId:context,executionAllowed:true};
  const dialogs=[],timers=new Set();
  const s=createSessionSupervisor({limits:{maxActive:3,maxRecords:8},
    acquire:()=>{acquires++;return {status:'owned',owner:{release:()=>{releases++;return released;}}};},
    scheduleDeadline:()=>()=>{},scheduleStartupDeadline:()=>()=>{}});
  const gate=createTerminalApprovalGate({supervisor:s,now:()=>at,approvalTtlMs:1000,
    resolveContext:(key,projectId)=>{resolves++;return key===client&&projectId==='project-a'?facts:null;},
    requestApproval:binding=>{const d=deferred();dialogs.push({binding,...d});return d.promise;},
    scheduleApprovalDeadline:(_ms,fn)=>{timers.add(fn);return ()=>timers.delete(fn);}});
  return {gate,s,dialogs,timers,get acquires(){return acquires;},get releases(){return releases;},get resolves(){return resolves;},
    change:f=>{facts=f;},advance:ms=>{at+=ms;},expire:()=>{for(const fn of [...timers])fn();},
    read:id=>gate.read(client,id),begin:(op='op1')=>gate.begin(client,intent(op))};
}
async function pending(f,op='op1'){
  const r=f.begin(op);
  assert.equal(r.status,'reserved');assert.equal(r.session.phase,'pendingApproval');
  assert.equal(Object.hasOwn(r,'handle'),false);
  assert.equal(Object.hasOwn(r.session,'rootIdentity'),false);
  assert.equal(Object.hasOwn(r.session,'contextId'),false);
  await until(()=>f.dialogs.length>0);
  return r.session.sessionId;
}
test('T03DA-P01 existing ledger and inert supervisor remain available without native modules',()=>{
  let calls=0;
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},acquire:()=>{calls++;return {status:'not-acquired'};},scheduleDeadline:()=>()=>{}});
  const a=s.reserve(client,root,intent());
  assert.equal(a.status,'reserved');assert.equal(a.session.phase,'pendingApproval');assert.equal(calls,0);
  return s.shutdown().then(r=>assert.deepEqual(r,released));
});
test('T03DA-R01 only trusted asynchronous approval starts the original session once; replay never opens another dialog',async()=>{
  const f=await fixture();
  try{
    const id=await pending(f);
    assert.equal(f.acquires,0);assert.equal(f.gate.canUse(client,id),false);
    assert.equal(f.gate.read('foreign-client',id),null);
    const again=f.begin();assert.equal(again.status,'replayed');assert.equal(again.session.sessionId,id);
    assert.equal(f.dialogs.length,1);
    assert.deepEqual(f.dialogs[0].binding,{clientKey:client,projectId:'project-a',rootIdentity:root,contextId:context,
      profileId:'cmd',sessionId:id,generation:f.read(id).generation});
    assert.ok(Object.isFrozen(f.dialogs[0].binding));
    f.dialogs[0].resolve(true);
    await until(()=>f.read(id).phase==='running');
    assert.equal(f.acquires,1);assert.equal(f.gate.canUse(client,id),true);
    assert.equal(f.gate.canUse('foreign-client',id),false);
    assert.equal(f.begin().status,'replayed');assert.equal(f.acquires,1);
    assert.equal(f.dialogs.length,1);
    assert.deepEqual(await f.gate.close(client,id),released);
    assert.equal(f.gate.canUse(client,id),false);assert.equal(f.releases,1);
  }finally{await f.gate.shutdown();}
});
test('T03DA-R02 raw renderer approval, root and context fields cannot bypass exact intent syntax',async()=>{
  const f=await fixture();
  try{
    let reads=0;
    for(const raw of [{...intent(),approved:true},{...intent(),rootIdentity:root},{...intent(),contextId:context},
      {...intent(),get profileId(){reads++;return 'cmd'}},{...intent(),sessionId:'chosen-by-renderer'}]){
      assert.equal(f.gate.begin(client,raw).status,'invalid');
    }
    assert.equal(reads,0);assert.equal(f.resolves,0);assert.equal(f.dialogs.length,0);assert.equal(f.acquires,0);
    f.change({...{rootIdentity:root,contextId:context,executionAllowed:false}});
    assert.equal(f.begin().status,'denied');assert.equal(f.dialogs.length,0);
  }finally{await f.gate.shutdown();}
});
test('T03DA-R03 denial, malformed decision and dialog rejection never acquire resources',async()=>{
  for(const answer of [false,{approved:true},null,'true',new Error('synthetic cancellation')]){
    const f=await fixture();
    try{
      const id=await pending(f);
      if(answer instanceof Error)f.dialogs[0].reject(answer);else f.dialogs[0].resolve(answer);
      await until(()=>f.read(id).phase==='closed'||f.read(id).phase==='failed');
      assert.equal(f.acquires,0);assert.equal(f.gate.canUse(client,id),false);
      assert.equal(f.timers.size,0);
    }finally{await f.gate.shutdown();}
  }
});
test('T03DA-R04 fresh root, context and permission must still match after approval',async()=>{
  for(const changed of [{rootIdentity:'root-b',contextId:context,executionAllowed:true},
    {rootIdentity:root,contextId:'context-b',executionAllowed:true},
    {rootIdentity:root,contextId:context,executionAllowed:false},null]){
    const f=await fixture();
    try{
      const id=await pending(f);f.change(changed);f.dialogs[0].resolve(true);
      await until(()=>f.read(id).phase==='closed'||f.read(id).phase==='failed');
      assert.equal(f.acquires,0);assert.equal(f.gate.canUse(client,id),false);
    }finally{await f.gate.shutdown();}
  }
});
test('T03DA-R05 approval timeout closes pending session even without a dialog response and late true cannot start',async()=>{
  const f=await fixture();
  try{
    const id=await pending(f);
    f.advance(1000);f.expire();
    await until(()=>f.read(id).phase==='closed'||f.read(id).phase==='failed');
    f.dialogs[0].resolve(true);await tick();await tick();
    assert.equal(f.acquires,0);assert.equal(f.gate.canUse(client,id),false);assert.equal(f.timers.size,0);
  }finally{await f.gate.shutdown();}
});
test('T03DA-R06 scoped revocation synchronously blocks use and pending approval; unrelated client cannot close',async()=>{
  const f=await fixture();
  try{
    const id=await pending(f);f.dialogs[0].resolve(true);
    await until(()=>f.read(id).phase==='running');
    const second=f.begin('op2');assert.equal(second.status,'reserved');
    await until(()=>f.dialogs.length===2);
    const id2=second.session.sessionId;
    assert.deepEqual(await f.gate.close('foreign-client',id),{status:'unknown'});
    assert.equal(f.gate.canUse(client,id),true);
    const revoked=f.gate.revoke(client,'project-a');
    assert.equal(f.gate.canUse(client,id),false);
    assert.equal(f.gate.canUse(client,id2),false);
    f.dialogs[1].resolve(true);
    assert.deepEqual(await revoked,released);
    await until(()=>['closed','failed'].includes(f.read(id2).phase));
    assert.equal(f.acquires,1);assert.equal(f.releases,1);
  }finally{await f.gate.shutdown();}
});
test('T03DA-R07 use requires fresh live binding; changed root revokes synchronously before release',async()=>{
  const f=await fixture();
  try{
    const id=await pending(f);f.dialogs[0].resolve(true);
    await until(()=>f.read(id).phase==='running');
    f.change({rootIdentity:'root-b',contextId:context,executionAllowed:true});
    assert.equal(f.gate.canUse(client,id),false);
    await until(()=>['closed','failed'].includes(f.read(id).phase));
    assert.equal(f.releases,1);assert.equal(f.gate.canUse(client,id),false);
  }finally{await f.gate.shutdown();}
});
test('T03DA-R08 shutdown seals new requests before late dialog response; no native acquisition',async()=>{
  const f=await fixture();
  const id=await pending(f);
  const first=f.gate.shutdown();assert.equal(f.gate.shutdown(),first);
  assert.equal(f.begin('after-shutdown').status,'sealed');
  f.dialogs[0].resolve(true);
  assert.deepEqual(await first,released);await tick();
  assert.equal(f.acquires,0);assert.equal(f.gate.canUse(client,id),false);
  assert.equal(f.timers.size,0);
});

test('T03DA-V01 expiry without scheduler callback and clock rollback cannot admit late approval',async()=>{
  for(const offset of [1000,-1]){
    const f=await fixture();
    try{
      const id=await pending(f);f.advance(offset);f.dialogs[0].resolve(true);
      await until(()=>['closed','failed'].includes(f.read(id).phase));
      assert.equal(f.acquires,0);assert.equal(f.timers.size,0);
    }finally{await f.gate.shutdown();}
  }
});
test('T03DA-V02 synchronous expiry and malformed scheduler result never open a dialog',async()=>{
  const {createTerminalApprovalGate}=await load();
  for(const scheduler of [(_ms,expire)=>{expire();return ()=>{};},()=>null,()=>{throw Error('timer failed');}]){
    let dialogs=0,acquires=0;
    const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},
      acquire:()=>{acquires++;return {status:'not-acquired'};},scheduleDeadline:()=>()=>{}});
    const gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
      resolveContext:()=>({rootIdentity:root,contextId:context,executionAllowed:true}),
      requestApproval:()=>{dialogs++;return true;},scheduleApprovalDeadline:scheduler});
    try{
      const r=gate.begin(client,intent());assert.equal(r.status,'reserved');
      await until(()=>['closed','failed'].includes(gate.read(client,r.session.sessionId).phase));
      assert.equal(dialogs,0);assert.equal(acquires,0);
    }finally{await gate.shutdown();}
  }
});
test('T03DA-V03 reentrant cancellation and changed context during final check cannot admit',async()=>{
  const {createTerminalApprovalGate}=await load();
  for(const mode of ['cancel-reentry','changed-context']){
    let gate,id,acquires=0,resolve,changed=false;
    const answer=new Promise(r=>{resolve=r;});
    const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},
      acquire:()=>{acquires++;return {status:'not-acquired'};},scheduleDeadline:()=>()=>{}});
    gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
      resolveContext:()=>({rootIdentity:root,contextId:changed?'context-new':context,executionAllowed:true}),
      requestApproval:()=>answer,scheduleApprovalDeadline:()=>()=>{
        if(mode==='cancel-reentry')void gate.close(client,id);else changed=true;
      }});
    try{
      id=gate.begin(client,intent()).session.sessionId;resolve(true);
      await until(()=>['closed','failed'].includes(gate.read(client,id).phase));
      assert.equal(acquires,0);assert.equal(gate.canUse(client,id),false);
    }finally{await gate.shutdown();}
  }
});
