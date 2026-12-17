import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,rm,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as tick} from 'node:timers/promises';
import {createProjectRuntime} from '../../../../apps/server/src/project-runtime.ts';
import {createPermissionService} from '../../../../packages/permission/index.ts';
import {inspectProjectRoot} from '../../../../packages/project-registry/index.ts';
import {createSessionSupervisor} from '../../../../plugins/terminal/host/session-supervisor.ts';
import {createTerminalApprovalGate} from '../../../../plugins/terminal/host/terminal-approval-gate.ts';

const load=()=>import('../../../../plugins/terminal/host/terminal-runtime-binding.ts');
const actorId='fixture-actor',client='client-a',projectId='project-a';
const intent={projectId,profileId:'cmd',operationId:'op-a'};
const released={status:'released'};
async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}assert.fail('fixture state deadline');}
async function withRuntime(fn){
  const base=await mkdtemp(join(tmpdir(),'ws-term-runtime-'));
  const root=join(base,'root');
  try{
    await mkdir(root);
    const i=inspectProjectRoot(root);assert.equal(i.status,'READY');
    const permission=createPermissionService([]);
    // Same minimal document stats and memory store composition as suite 42.
    const store={durability:'memory',load:()=>[{projectId,name:'Fixture A',rootDir:root,
      canonicalRoot:i.canonicalRoot,rootToken:i.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'}]};
    const document={projectSessionStats:()=>({activeViews:0,dirty:0,saving:0,unknown:0,conflicted:0,cleanIdle:0}),
      markProjectStale:()=>0};
    const runtime=createProjectRuntime({actorId,document,permission,store,grantSource:'os-dialog'});
    let liveContext='context-a',eligible=true,disposed=false;
    const opts={actorId,runtime,permission,isDisposed:()=>disposed,
      resolveClientContext:key=>key===client?liveContext:null,
      executionEligible:(key,id)=>eligible&&key===client&&id===projectId};
    await fn({base,root,runtime,permission,opts,context:v=>{liveContext=v;},
      eligible:v=>{eligible=v;},dispose:()=>{disposed=true;}});
  }finally{await rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
test('T03DB1-P01 actual ProjectRuntime and PermissionService root grant control',async()=>{
  await withRuntime(f=>{
    const h=f.runtime.assertUsable(projectId);
    for(const action of ['read','write'])assert.equal(f.permission.authorize({actorId,action,resourcePath:'',providerId:h.providerId}).allowed,true);
    assert.equal(f.permission.authorize({actorId:'foreign',action:'write',resourcePath:'',providerId:h.providerId}).allowed,false);
  });
});
test('T03DB1-R01 actual runtime resolves only private opaque facts with separate execution eligibility',async()=>{
  const {createTerminalRuntimeBinding}=await load();
  await withRuntime(f=>{
    const b=createTerminalRuntimeBinding(f.opts),facts=b.resolveContext(client,projectId);
    assert.deepEqual(Object.keys(facts).sort(),['contextId','executionAllowed','rootIdentity']);
    assert.ok(Object.isFrozen(facts));assert.equal(facts.executionAllowed,true);
    assert.equal(facts.contextId,'context-a');assert.match(facts.rootIdentity,/^[a-f0-9]{64}$/);
    assert.deepEqual(b.resolveContext(client,projectId),facts);
    assert.equal(JSON.stringify(facts).includes(f.root),false);
    assert.equal(b.resolveContext('foreign',projectId),null);
    assert.equal(b.resolveContext(client,'unknown-project'),null);
    f.eligible(false);assert.equal(b.resolveContext(client,projectId),null);
    // Read/write still granted; cannot substitute for explicit terminal eligibility.
    const h=f.runtime.assertUsable(projectId);
    assert.equal(f.permission.authorize({actorId,action:'write',resourcePath:'',providerId:h.providerId}).allowed,true);
  });
});
test('T03DB1-R02 actual permission loss, unavailable root, client change and disposal fail closed',async()=>{
  const {createTerminalRuntimeBinding}=await load();
  await withRuntime(async f=>{
    const b=createTerminalRuntimeBinding(f.opts),first=b.resolveContext(client,projectId);
    const h=f.runtime.assertUsable(projectId);
    const grant={actorId,action:'write',scope:'',providerId:h.providerId};
    f.permission.revoke(grant);assert.equal(b.resolveContext(client,projectId),null);
    f.permission.grant(grant);assert.deepEqual(b.resolveContext(client,projectId),first);
    f.context('context-b');assert.equal(b.resolveContext(client,projectId).contextId,'context-b');
    f.context(null);assert.equal(b.resolveContext(client,projectId),null);
    f.context('context-b');
    await rename(f.root,join(f.base,'old-root'));await mkdir(f.root);
    assert.equal(b.resolveContext(client,projectId),null);
  });
  await withRuntime(f=>{
    const b=createTerminalRuntimeBinding(f.opts);f.dispose();
    assert.equal(b.resolveContext(client,projectId),null);
  });
});
test('T03DB1-R03 actual structure barrier denies terminal resolution without taking a disk lease',async()=>{
  const {createTerminalRuntimeBinding}=await load();
  await withRuntime(async f=>{
    const b=createTerminalRuntimeBinding(f.opts);
    assert.ok(b.resolveContext(client,projectId));
    await f.runtime.withStructureChange(projectId,()=>{
      assert.equal(b.resolveContext(client,projectId),null);
    });
    assert.ok(b.resolveContext(client,projectId));
  });
});
test('T03DB1-R04 malformed or throwing trusted context ports deny before approval',async()=>{
  const {createTerminalRuntimeBinding}=await load();
  await withRuntime(f=>{
    for(const value of [false,{},'true',null]){
      const b=createTerminalRuntimeBinding({...f.opts,executionEligible:()=>value});
      assert.equal(b.resolveContext(client,projectId),null);
    }
    const b=createTerminalRuntimeBinding({...f.opts,resolveClientContext:()=>{throw Error('fixture disconnect');}});
    assert.equal(b.resolveContext(client,projectId),null);
    assert.throws(()=>createTerminalRuntimeBinding({...f.opts,extra:true}));
  });
});
test('T03DB1-R05 supervisor final queued admission rejects false, malformed and throwing predicate',async()=>{
  for(const check of [()=>false,()=>({allowed:true}),()=>{throw Error('fixture revocation');}]){
    let acquisitions=0;
    const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},
      acquire:()=>{acquisitions++;return {status:'owned',owner:{release:()=>released}};},scheduleDeadline:()=>()=>{}});
    try{
      const a=s.reserve(client,'root-a',intent);
      assert.notEqual((await s.start(a.handle,check)).phase,'running');
      assert.equal(acquisitions,0);
      assert.deepEqual(await s.close(a.handle),released);
    }finally{await s.shutdown();}
  }
});
test('T03DB1-R06 real permission revoked during queued startup prevents inert acquisition',async()=>{
  const {createTerminalRuntimeBinding}=await load();
  await withRuntime(async f=>{
    const b=createTerminalRuntimeBinding(f.opts);
    const h=f.runtime.assertUsable(projectId);
    let acquisitions=0;
    const s=createSessionSupervisor({limits:{maxActive:1,maxRecords:2},
      acquire:()=>{acquisitions++;return {status:'owned',owner:{release:()=>released}};},scheduleDeadline:()=>()=>{},
      scheduleStartupDeadline:()=>{f.permission.revoke({actorId,action:'write',scope:'',providerId:h.providerId});return ()=>{};}});
    const gate=createTerminalApprovalGate({supervisor:s,now:()=>1000,approvalTtlMs:1000,
      resolveContext:b.resolveContext,requestApproval:()=>true,scheduleApprovalDeadline:()=>()=>{}});
    try{
      const r=gate.begin(client,intent);assert.equal(r.status,'reserved');
      await until(()=>['closed','failed','running'].includes(gate.read(client,r.session.sessionId).phase));
      assert.notEqual(gate.read(client,r.session.sessionId).phase,'running');
      assert.equal(acquisitions,0);
      assert.equal(gate.canUse(client,r.session.sessionId),false);
      assert.deepEqual(await gate.shutdown(),released);
    }finally{await gate.shutdown();}
  });
});
