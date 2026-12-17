import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {createSessionTokenStore} from '../../../../apps/server/src/session-token.ts';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {createTerminalApprovalGate} from '../../../../plugins/terminal/host/terminal-approval-gate.ts';
const load=()=>import('../../../../plugins/terminal/host/terminal-client-lifetime.ts');
const released=Object.freeze({status:'released'}),unconfirmed=Object.freeze({status:'unconfirmed'});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('fixture state deadline');}
function connection(){
  const c=new AbortController();let live=true;
  const proof=Object.freeze({signal:c.signal,isLive:()=>live});
  return {proof,disconnect:()=>c.abort(),invalidate:()=>{live=false;}};
}
async function fixture(revoke=()=>released,maxClients=2){
  const {createTerminalClientLifetime}=await load();
  let now=1000;const timers=new Set(),calls=[];
  const lifetime=createTerminalClientLifetime({maxClients,idleMs:1000,now:()=>now,
    scheduleDeadline:(_ms,fn)=>{timers.add(fn);return ()=>timers.delete(fn);},
    revokeClient:key=>{calls.push(key);return revoke(key);}});
  return {lifetime,calls,timers,advance:n=>{now+=n;},fire:()=>{for(const fn of [...timers])fn();}};
}
function gateFixture(resolveContext){
  const dialogs=[];let acquired=0,releasedCount=0;
  const s=createSessionSupervisor({limits:{maxActive:4,maxRecords:12},acquire:()=>{
    acquired++;return {status:'owned',owner:{release:()=>{releasedCount++;return released;}}};
  },scheduleDeadline:()=>()=>{}});
  const gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
    resolveContext,requestApproval:(binding,signal)=>{const d=deferred();dialogs.push({...d,binding,signal});return d.promise;},
    scheduleApprovalDeadline:()=>()=>{}});
  return {gate,dialogs,get acquired(){return acquired;},get releasedCount(){return releasedCount;}};
}
const intent=(projectId,operationId)=>({projectId,operationId,profileId:'cmd'});
test('T03DB2C-P01 existing request token FIFO is not durable client consent',()=>{
  const t=createSessionTokenStore({maxTokens:1});
  const a=t.issue();assert.equal(t.validate(a),true);
  const b=t.issue();assert.equal(t.validate(a),false);assert.equal(t.validate(b),true);
  assert.equal(t.size(),1);
});
test('T03DB2C-R01 trusted retained connection creates private identities; copies and replay cannot renew',async()=>{
  const f=await fixture(),c=connection();
  try{
    const lease=f.lifetime.attach(c.proof);assert.ok(lease);assert.ok(Object.isFrozen(lease));
    assert.deepEqual(Object.keys(lease).sort(),['clientKey','contextId']);
    assert.equal(typeof lease.clientKey,'string');assert.ok(lease.clientKey.length>=16);
    assert.notEqual(lease.clientKey,lease.contextId);
    assert.equal(f.lifetime.resolveClientContext(lease.clientKey),lease.contextId);
    assert.equal(f.lifetime.attach(c.proof),null);
    assert.equal(f.lifetime.heartbeat({...lease}),false);
    assert.equal(f.lifetime.heartbeat(lease),true);
    assert.equal(f.lifetime.resolveClientContext('invented-client'),null);
    assert.deepEqual(await f.lifetime.invalidate({...lease}),{status:'unknown'});
    assert.deepEqual(await f.lifetime.invalidate(lease),released);
    assert.equal(f.lifetime.resolveClientContext(lease.clientKey),null);
    assert.equal(f.lifetime.attach(c.proof),null);
    const other=f.lifetime.attach(connection().proof);
    assert.notEqual(other.clientKey,lease.clientKey);assert.notEqual(other.contextId,lease.contextId);
  }finally{await f.lifetime.shutdown();}
});
test('T03DB2C-R02 renewal does not change identity; stale timer cannot expire renewed lease; exact deadline denies',async()=>{
  const f=await fixture(),c=connection();
  try{
    const lease=f.lifetime.attach(c.proof),old=[...f.timers][0];
    assert.equal(typeof old,'function');
    f.advance(900);assert.equal(f.lifetime.heartbeat(lease),true);
    f.advance(100);old();assert.equal(f.lifetime.resolveClientContext(lease.clientKey),lease.contextId);
    f.advance(900); // renewed deadline: now=2900
    assert.equal(f.lifetime.heartbeat(lease),false);
    assert.equal(f.lifetime.resolveClientContext(lease.clientKey),null);
    await until(()=>f.calls.length===1);assert.deepEqual(f.calls,[lease.clientKey]);
  }finally{await f.lifetime.shutdown();}
});
test('T03DB2C-R03 disconnect, token-proof loss and independent idle timer revoke without user operation',async()=>{
  for(const mode of ['disconnect','proof-loss','idle','clock-rollback']){
    const f=await fixture(),c=connection();
    try{
      const lease=f.lifetime.attach(c.proof);
      if(mode==='disconnect')c.disconnect();
      else if(mode==='proof-loss'){c.invalidate();await f.lifetime.sweep();}
      else if(mode==='clock-rollback'){f.advance(-1);await f.lifetime.sweep();}
      else {f.advance(1000);f.fire();}
      assert.equal(f.lifetime.resolveClientContext(lease.clientKey),null);
      assert.equal(f.lifetime.heartbeat(lease),false);
      await until(()=>f.calls.length===1);
      assert.deepEqual(await f.lifetime.invalidate(lease),released);
      assert.equal(f.calls.length,1);
    }finally{await f.lifetime.shutdown();}
  }
});
test('T03DB2C-R04 capacity never evicts a live lease or reuses unresolved cleanup; shutdown retains uncertainty',async()=>{
  const pending=deferred(),f=await fixture(()=>pending.promise,1);
  const a=f.lifetime.attach(connection().proof);
  assert.ok(a);assert.equal(f.lifetime.attach(connection().proof),null);
  const close=f.lifetime.invalidate(a);assert.equal(f.lifetime.invalidate(a),close);
  assert.equal(f.lifetime.resolveClientContext(a.clientKey),null);
  assert.equal(f.lifetime.attach(connection().proof),null);
  pending.resolve(unconfirmed);assert.deepEqual(await close,unconfirmed);
  assert.equal(f.lifetime.attach(connection().proof),null);
  const stop=f.lifetime.shutdown();assert.equal(f.lifetime.shutdown(),stop);
  assert.deepEqual(await stop,unconfirmed);assert.equal(f.calls.length,1);
});
test('T03DB2C-R05 malformed/pre-aborted/false proof cannot register, no accessors, no renderer identity',async()=>{
  const f=await fixture();let reads=0;
  const a=connection();a.disconnect();
  try{
    for(const raw of [null,'token',{signal:new AbortController().signal,isLive:()=>false},
      {signal:new AbortController().signal,isLive:()=>({allowed:true})},
      {signal:new AbortController().signal,isLive:()=>{throw Error('fixture');}},
      {signal:new AbortController().signal,get isLive(){reads++;return ()=>true;}},
      {...connection().proof,clientKey:'renderer-key'},a.proof]){
      assert.equal(f.lifetime.attach(raw),null);
    }
    assert.equal(reads,0);assert.equal(f.calls.length,0);
    assert.equal(f.timers.size,0);
  }finally{await f.lifetime.shutdown();}
});
test('T03DB2C-R06 gate revokes all projects for one client before abort callbacks, preserves other client',async()=>{
  const f=gateFixture((key)=>({rootIdentity:'root-a',contextId:'context-'+key,executionAllowed:true}));
  const a=f.gate.begin('a',intent('p1','op1')),b=f.gate.begin('a',intent('p2','op2')),c=f.gate.begin('b',intent('p1','op1'));
  try{
    f.dialogs[0].resolve(true);f.dialogs[2].resolve(true);
    await until(()=>f.gate.read('a',a.session.sessionId).phase==='running'&&f.gate.read('b',c.session.sessionId).phase==='running');
    let observed;
    f.dialogs[1].signal.addEventListener('abort',()=>{observed=f.gate.canUse('a',a.session.sessionId);},{once:true});
    const revoked=f.gate.revokeClient('a');
    assert.equal(f.gate.canUse('a',a.session.sessionId),false);
    assert.equal(f.dialogs[1].signal.aborted,true);assert.equal(observed,false);
    assert.equal(f.gate.canUse('b',c.session.sessionId),true);
    f.dialogs[1].resolve(true);
    assert.deepEqual(await revoked,released);
    assert.equal(f.acquired,2);assert.equal(f.releasedCount,1);
    assert.equal(f.gate.read('a',b.session.sessionId).phase==='closed'||f.gate.read('a',b.session.sessionId).phase==='failed',true);
  }finally{for(const d of f.dialogs)d.resolve(false);await f.gate.shutdown();}
});
test('T03DB2C-R07 lifetime disconnect integrates with pending and running approval; reconnect never inherits',async()=>{
  let gate;
  const f=await fixture(key=>gate.revokeClient(key)),conn=connection();
  const g=gateFixture(key=>{
    const ctx=f.lifetime.resolveClientContext(key);
    return ctx?{rootIdentity:'root-a',contextId:ctx,executionAllowed:true}:null;
  });
  gate=g.gate;
  try{
    const lease=f.lifetime.attach(conn.proof),a=gate.begin(lease.clientKey,intent('p1','op1'));
    g.dialogs[0].resolve(true);await until(()=>gate.read(lease.clientKey,a.session.sessionId).phase==='running');
    const b=gate.begin(lease.clientKey,intent('p2','op2'));
    conn.disconnect();
    assert.equal(gate.canUse(lease.clientKey,a.session.sessionId),false);
    assert.equal(g.dialogs[1].signal.aborted,true);
    assert.equal(gate.begin(lease.clientKey,intent('p3','op3')).status,'denied');
    g.dialogs[1].resolve(true);
    assert.deepEqual(await f.lifetime.invalidate(lease),released);
    const fresh=f.lifetime.attach(connection().proof);
    assert.ok(fresh);assert.notEqual(fresh.clientKey,lease.clientKey);
    assert.equal(gate.read(fresh.clientKey,b.session.sessionId),null);
    assert.equal(g.acquired,1);assert.equal(g.releasedCount,1);
  }finally{for(const d of g.dialogs)d.resolve(false);await f.lifetime.shutdown();await gate.shutdown();}
});
test('T03DB2C-R08 shutdown seals every client before invoking revoke; reentry cannot renew or attach',async()=>{
  let f,a,b,observed;
  f=await fixture(()=>{observed=[f.lifetime.resolveClientContext(a.clientKey),
    f.lifetime.resolveClientContext(b.clientKey),f.lifetime.heartbeat(b),f.lifetime.attach(connection().proof)];return released;});
  a=f.lifetime.attach(connection().proof);b=f.lifetime.attach(connection().proof);
  const stop=f.lifetime.shutdown();assert.equal(f.lifetime.shutdown(),stop);
  assert.equal(f.lifetime.resolveClientContext(a.clientKey),null);
  assert.deepEqual(await stop,released);
  assert.deepEqual(observed,[null,null,false,null]);assert.equal(f.calls.length,2);
  assert.equal(f.timers.size,0);
});

test('T03DB2C-V01 duplicate signal wrapper and reentrant liveness cannot register or renew',async()=>{
  const f=await fixture(),c=new AbortController();
  let lease,nested,inside;
  const proof={signal:c.signal,isLive:()=>{
    nested=f.lifetime.attach({signal:c.signal,isLive:()=>true});
    if(lease)inside=f.lifetime.resolveClientContext(lease.clientKey);
    return true;
  }};
  try{
    lease=f.lifetime.attach(proof);assert.ok(lease);assert.equal(nested,null);
    assert.equal(f.lifetime.resolveClientContext(lease.clientKey),lease.contextId);
    assert.equal(inside,null);assert.equal(nested,null);
    assert.equal(f.lifetime.attach({...proof}),null);
  }finally{await f.lifetime.shutdown();}
});
test('T03DB2C-V02 malformed, throwing or synchronous deadline scheduler fails closed',async()=>{
  const {createTerminalClientLifetime}=await load();
  for(const schedule of [()=>null,()=>{throw Error('fixture');},(_ms,expire)=>{expire();return ()=>{};}]){
    let calls=0;
    const l=createTerminalClientLifetime({maxClients:1,idleMs:1000,now:()=>1000,scheduleDeadline:schedule,
      revokeClient:()=>{calls++;return released;}});
    try{assert.equal(l.attach(connection().proof),null);assert.equal(calls,1);}
    finally{assert.deepEqual(await l.shutdown(),released);}
  }
});
test('T03DB2C-V03 disconnect during pending acquire denies readiness and releases late owned resource',async()=>{
  let gate,acquires=0,releases=0,workerSignal;
  const owned=deferred(),conn=connection(),f=await fixture(key=>gate.revokeClient(key));
  const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:3},acquire:(_handle,context)=>{
    acquires++;workerSignal=context.signal;return owned.promise;
  },scheduleDeadline:()=>()=>{}});
  gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
    resolveContext:key=>{const contextId=f.lifetime.resolveClientContext(key);return contextId?{rootIdentity:'root-a',contextId,executionAllowed:true}:null;},
    requestApproval:()=>true,scheduleApprovalDeadline:()=>()=>{}});
  try{
    const lease=f.lifetime.attach(conn.proof),r=gate.begin(lease.clientKey,intent('p1','op1'));
    await until(()=>acquires===1);
    assert.equal(gate.read(lease.clientKey,r.session.sessionId).phase,'starting');
    conn.disconnect();assert.equal(workerSignal.aborted,true);
    assert.equal(gate.read(lease.clientKey,r.session.sessionId).phase,'closing');
    assert.equal(gate.canUse(lease.clientKey,r.session.sessionId),false);
    owned.resolve({status:'owned',owner:{release:()=>{releases++;return released;}}});
    assert.deepEqual(await f.lifetime.invalidate(lease),released);assert.equal(releases,1);
    assert.equal(gate.canUse(lease.clientKey,r.session.sessionId),false);
  }finally{owned.resolve({status:'not-acquired'});await f.lifetime.shutdown();await gate.shutdown();}
});
test('T03DB2C-V04 actual request token eviction is observed through trusted proof; no token stored in lease',async()=>{
  const f=await fixture(),t=createSessionTokenStore({maxTokens:1}),token=t.issue(),c=new AbortController();
  try{
    const lease=f.lifetime.attach({signal:c.signal,isLive:()=>t.validate(token)});
    assert.ok(lease);assert.equal(JSON.stringify(lease).includes(token),false);
    t.issue();assert.equal(t.validate(token),false);
    assert.deepEqual(await f.lifetime.sweep(),released);
    assert.equal(f.lifetime.resolveClientContext(lease.clientKey),null);
    assert.deepEqual(f.calls,[lease.clientKey]);
  }finally{await f.lifetime.shutdown();}
});
