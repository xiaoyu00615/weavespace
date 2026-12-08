import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPluginRuntime, type PluginModule } from '../../packages/plugin-runtime/index.ts';
import { readFileSync } from 'node:fs';
const manifest=(id:string)=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:['workspace.side-panel'],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}});
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
type Event={readonly pluginId:string;readonly status:string};
function subscribe(runtime:ReturnType<typeof createPluginRuntime>,listener:(event:Event)=>void){
  const port=runtime as unknown as {subscribeLifecycle?:(fn:(event:Event)=>void)=>()=>void};
  assert.equal(typeof port.subscribeLifecycle,'function','UI-F06-03 missing lifecycle subscription');
  return port.subscribeLifecycle!(listener);
}
function ownerModule(guard:unknown,stop=()=>{}):PluginModule{
  return {canDeactivate:guard,deactivate:stop} as PluginModule;
}
test('L01 owner busy/dirty/pending guard blocks stop including legacy force, then permits idle stop',async()=>{
  const r=createPluginRuntime();let busy=true,stops=0;
  assert.ok(r.register(manifest('review.busy'),ownerModule(()=>!busy,()=>{stops++;})).ok);
  await r.activate('review.busy');
  for(const options of [{},{force:true}]){
    const result=await r.deactivate('review.busy',options);
    assert.equal(result.ok,false);assert.equal(result.errorCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
    assert.equal(r.status('review.busy')?.status,'ACTIVE');assert.equal(stops,0);
  }
  busy=false;assert.ok((await r.deactivate('review.busy')).ok);assert.equal(stops,1);
});
test('L02 throwing, nonboolean, async and nonfunction guards fail closed without raw error',async()=>{
  for(const guard of [()=>{throw Error('private-guard-detail');},()=>undefined,()=>Promise.resolve(true),'not a function']){
    const r=createPluginRuntime();let stopped=false;
    assert.ok(r.register(manifest('review.guard'),ownerModule(guard,()=>{stopped=true;})).ok);
    await r.activate('review.guard');
    const out=await r.deactivate('review.guard');
    assert.equal(out.ok,false);assert.equal(out.errorCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
    assert.equal(stopped,false);assert.equal(r.status('review.guard')?.status,'ACTIVE');
    assert.doesNotMatch(JSON.stringify(out),/private-guard-detail/);
  }
});
test('L03 preexisting editor dirty guard remains independent of owner guard',async()=>{
  let dirty=true,allowed=true,stops=0;
  const r=createPluginRuntime({hasDirtyState:()=>dirty});
  r.register(manifest('review.editor'),ownerModule(()=>allowed,()=>{stops++;}));await r.activate('review.editor');
  assert.equal((await r.deactivate('review.editor')).ok,false);
  dirty=false;allowed=false;assert.equal((await r.deactivate('review.editor')).ok,false);
  allowed=true;assert.equal((await r.deactivate('review.editor')).ok,true);assert.equal(stops,1);
});
test('L04 runtime publishes completed records and intermediate activation/deactivation before hooks settle',async()=>{
  const r=createPluginRuntime();const events:Event[]=[];const a=deferred(),d=deferred(),aEntered=deferred(),dEntered=deferred();
  const off=subscribe(r,e=>{assert.ok(Object.isFrozen(e));events.push(e);});
  r.register(manifest('review.transitions'),{activate:()=>{aEntered.resolve();return a.promise;},deactivate:()=>{dEntered.resolve();return d.promise;}});
  const activation=r.activate('review.transitions');await aEntered.promise;
  assert.deepEqual(events.map(x=>x.status),['REGISTERED','ACTIVATING']);a.resolve();await activation;
  const stop=r.deactivate('review.transitions');await dEntered.promise;
  assert.deepEqual(events.map(x=>x.status),['REGISTERED','ACTIVATING','ACTIVE','DEACTIVATING']);d.resolve();await stop;
  assert.deepEqual(events.map(x=>x.status),['REGISTERED','ACTIVATING','ACTIVE','DEACTIVATING','INACTIVE']);
  assert.ok(events.every(e=>e.pluginId==='review.transitions'&&Object.keys(e).sort().join(',')==='pluginId,status'));
  off();await r.activate('review.transitions');assert.equal(events.length,5);
});
test('L05 faulty observer cannot prevent lifecycle, other observer receives terminal failure',async()=>{
  const r=createPluginRuntime();const events:Event[]=[];
  subscribe(r,()=>{throw Error('observer');});subscribe(r,e=>events.push(e));
  r.register(manifest('review.error'),{activate(){throw Error('activation failed');}});
  assert.equal((await r.activate('review.error'))?.status,'QUARANTINED');
  assert.deepEqual(events.map(x=>x.status),['REGISTERED','ACTIVATING','QUARANTINED']);
});
test('L06 guard checked inside serial lifecycle after activation completes',async()=>{
  const r=createPluginRuntime();const a=deferred();let allowed=true,stops=0;
  r.register(manifest('review.serial'),{...ownerModule(()=>allowed,()=>{stops++;}),activate:()=>a.promise});
  const activation=r.activate('review.serial');const stop=r.deactivate('review.serial');allowed=false;a.resolve();
  await activation;const out=await stop;assert.equal(out.ok,false);assert.equal(stops,0);assert.equal(r.status('review.serial')?.status,'ACTIVE');
});
test('L07 Shell subscribes to runtime transitions rather than only the toggle wrapper',()=>{
  const ctx=readFileSync(new URL('../../apps/shell/src/capabilities/CapabilityContext.tsx',import.meta.url),'utf8');
  assert.match(ctx,/registry\.runtime\.subscribeLifecycle/);
  assert.match(ctx,/setEnabled:\s*\(pluginId, enabled\)\s*=>\s*registry\.setEnabled/);
  assert.doesNotMatch(ctx,/const result = await registry\.setEnabled\(pluginId, enabled\);\s*setRevision/);
});
