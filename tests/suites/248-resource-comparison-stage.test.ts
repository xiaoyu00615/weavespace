import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import {createResourceController} from '../../apps/shell/src/resource-views/resource-controller.ts';
import {RESOURCE_VIEW_LIMITS} from '../../apps/shell/src/resource-views/resource-budget.ts';
import {stageResourceComparison} from '../../apps/shell/src/resource-views/compare-stage.ts';
import {reference} from '../fixtures/resource-pane-fixture.ts';
const items=[{id:'a',reference:reference('a.png')},{id:'b',reference:reference('b.png')}];
const bytes=new Uint8Array([1,2,3,4]);
function fixture(fail=false,totalPixels=32,encodedBytes=32){
 return createResourceController({admitted:()=>true,inspect:()=>({width:3,height:3}),read:async r=>{
  if(fail&&r.path==='b.png')throw Error('fixture failure');return new Uint8Array(bytes);
 }},{...RESOURCE_VIEW_LIMITS,itemBytes:8,encodedBytes,itemPixels:16,totalPixels});
}
test('IMG05-05 all resources ready before a single commit',async()=>{
 const c=fixture();let commits=0;
 const result=await stageResourceComparison(c,items,()=>true,new AbortController().signal,()=>{commits++;assert.ok(items.every(i=>c.getView(i.id)?.status==='ready'));return true;});
 assert.equal(result,'opened');assert.equal(commits,1);assert.equal(c.stats().views,2);c.dispose();
});
test('IMG05-06 read, encoded and aggregate pixel failures rollback every staged reference',async()=>{
 for(const c of [fixture(true),fixture(false,16),fixture(false,32,8)]){
  let commits=0;assert.equal(await stageResourceComparison(c,items,()=>true,new AbortController().signal,()=>{commits++;return true;}),'resource-failed');
  assert.equal(commits,0);assert.equal(c.stats().views,0);assert.equal(c.stats().encoded,0);c.dispose();
 }
});
test('IMG05-07 cancellation preserves existing cache and suppresses late commit',async()=>{
 const c=fixture();c.open('existing',reference('a.png'));await settle();
 const abort=new AbortController();let commits=0;
 const staged=stageResourceComparison(c,items,()=>true,abort.signal,()=>{commits++;return true;});abort.abort();
 assert.equal(await staged,'cancelled');await settle();
 assert.equal(commits,0);assert.equal(c.stats().views,1);assert.equal(c.getView('existing')?.status,'ready');c.dispose();
});
test('IMG05-08 stale workspace and rejected commit never publish staged resources',async()=>{
 for(const stale of [true,false]){
  const c=fixture();let valid=true,commits=0;
  const staged=stageResourceComparison(c,items,()=>valid,new AbortController().signal,()=>{commits++;return false;});
  if(stale)valid=false;
  assert.equal(await staged,stale?'cancelled':'denied');assert.equal(commits,stale?0:1);assert.equal(c.stats().views,0);c.dispose();
 }
});
