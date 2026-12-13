import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHostPluginSnapshot} from '../../apps/shell/src/capabilities/host-plugin-snapshot.ts';
const deferred=()=>{let resolve!:(rows:readonly string[])=>void;let reject!:(e:Error)=>void;const promise=new Promise<readonly string[]>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
test('ARCH-L08 host publication occurs after snapshot commit, even if an observer throws',async()=>{
 let rows=['active'];const s=createHostPluginSnapshot(()=>true,async()=>rows);
 const seen:string[][]=[];s.subscribe(()=>{throw Error('observer');});const off=s.subscribe(()=>seen.push([...s.list()]));
 await s.refresh();rows=['inactive'];await s.refresh();off();rows=[];await s.refresh();
 assert.deepEqual(seen,[['active'],['inactive']]);assert.deepEqual(s.list(),[]);assert.ok(Object.isFrozen(s.list()));
});
test('ARCH-L09 stale success and stale failure cannot overwrite a newer Host snapshot',async()=>{
 const a=deferred(),b=deferred(),c=deferred(),d=deferred();const pending=[a,b,c,d];const s=createHostPluginSnapshot(()=>true,()=>pending.shift()!.promise);let calls=0;s.subscribe(()=>calls++);
 const old=s.refresh(),fresh=s.refresh();b.resolve(['new']);await fresh;a.resolve(['old']);await old;
 const failing=s.refresh(),latest=s.refresh();d.resolve(['latest']);await latest;c.reject(Error('old error'));await failing;
 assert.deepEqual(s.list(),['latest']);assert.equal(calls,2);
});
test('ARCH-L10 revocation while reading, denied refresh and read failure clear hosted facts',async()=>{
 let allowed=true;const a=deferred();let loads=0;const s=createHostPluginSnapshot(()=>allowed,()=>{loads++;return loads===1?Promise.resolve(['active']):loads===2?a.promise:Promise.reject(Error('unavailable'));});
 await s.refresh();const pending=s.refresh();allowed=false;a.resolve(['late']);await pending;assert.deepEqual(s.list(),[]);
 await s.refresh();assert.equal(loads,2);allowed=true;await s.refresh();assert.equal(loads,3);assert.deepEqual(s.list(),[]);
});
test('ARCH-L11 explicit denied refresh invalidates in-flight results',async()=>{
 let allowed=true;const a=deferred();const s=createHostPluginSnapshot(()=>allowed,()=>a.promise);
 const pending=s.refresh();allowed=false;await s.refresh();allowed=true;a.resolve(['stale']);await pending;assert.deepEqual(s.list(),[]);
});
