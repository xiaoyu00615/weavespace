import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import {projectResourceReference,type ResourceReference} from '../../packages/contracts/resource-view.ts';
import {createResourceController} from '../../apps/shell/src/resource-views/resource-controller.ts';
import {RESOURCE_VIEW_LIMITS} from '../../apps/shell/src/resource-views/resource-budget.ts';
function ref(path='a.png',anchor='tree:1'){const r=projectResourceReference({workspaceKey:'w',projectId:'p',path,anchor,extension:'.png',providerId:'viewer'});assert.ok(r);return r;}
function fixture(patch:Partial<typeof RESOURCE_VIEW_LIMITS>={}){
 let admitted=true;
 const reads:Array<{ref:ResourceReference;signal:AbortSignal;allowed:()=>boolean;resolve:(b:Uint8Array)=>void;reject:(e:Error)=>void}>=[];
 const limits={...RESOURCE_VIEW_LIMITS,itemBytes:8,encodedBytes:16,itemPixels:16,totalPixels:32,...patch};
 const c=createResourceController({admitted:()=>admitted,inspect:(_r,b)=>({width:b[0],height:b[1]}),
  read:(r,signal,allowed)=>new Promise((resolve,reject)=>reads.push({ref:r,signal,allowed,resolve,reject}))},limits);
 return {c,reads,revoke(){admitted=false;},grant(){admitted=true;}};
}
const pixels=(w=2,h=2)=>new Uint8Array([w,h,1,2]);
test('IMG02-01 concurrent identical references share one request and one byte allocation',async()=>{
 const {c,reads}=fixture();assert.equal(c.open('a',ref()),'opened');assert.equal(c.open('b',ref()),'opened');
 await settle();assert.equal(reads.length,1);assert.equal(c.stats().reserved,8);
 reads[0].resolve(pixels());await settle();
 assert.equal(c.getView('a')?.status,'ready');assert.equal(c.getView('a')?.bytes,c.getView('b')?.bytes);
 assert.deepEqual(c.stats(),{views:2,entries:1,active:0,encoded:4,reserved:0,pixels:8});
 c.close('a');assert.equal(c.getView('b')?.status,'ready');assert.equal(c.stats().pixels,4);
 c.close('b');assert.equal(c.stats().encoded,0);assert.equal(c.stats().entries,0);
 c.open('c',ref());await settle();assert.equal(reads.length,2);c.dispose();reads[1].resolve(pixels());await settle();
});
test('IMG02-02 distinct anchors and files never share; bounded concurrency and FIFO',async()=>{
 const {c,reads}=fixture();c.open('a',ref());c.open('b',ref('a.png','tree:2'));c.open('c',ref('c.png'));
 await settle();assert.equal(reads.length,2);assert.equal(c.getView('c')?.status,'queued');assert.equal(c.stats().reserved,16);
 reads[1].resolve(pixels());await settle();assert.equal(c.getView('b')?.status,'ready');assert.equal(reads.length,2);
 reads[0].resolve(pixels());await settle();assert.equal(reads.length,3);assert.equal(reads[2].ref.path,'c.png');
 reads[2].resolve(pixels());await settle();assert.equal(c.getView('c')?.status,'ready');assert.equal(c.stats().encoded,12);
});
test('IMG02-03 aborted work retains reservation until settled and late completion cannot resurrect',async()=>{
 const {c,reads}=fixture({concurrent:1});c.open('a',ref());await settle();c.close('a');
 assert.equal(reads[0].signal.aborted,true);assert.equal(reads[0].allowed(),false);assert.equal(c.stats().reserved,8);
 c.open('a',ref());await settle();assert.equal(reads.length,1);assert.equal(c.getView('a')?.status,'queued');
 reads[0].resolve(pixels(3,3));await settle();assert.equal(reads.length,2);assert.equal(c.getView('a')?.status,'loading');
 reads[1].resolve(pixels());await settle();assert.equal(c.getView('a')?.pixels,4);
});
test('IMG02-04 revocation removes ready and pending entries; regrant never reads implicitly',async()=>{
 const f=fixture();const {c,reads}=f;c.open('a',ref());c.open('b',ref('b.png'));await settle();
 reads[0].resolve(pixels());await settle();f.revoke();assert.equal(c.getView('a'),null);c.invalidate();
 assert.equal(c.stats().encoded,0);assert.equal(c.stats().views,0);assert.equal(reads[1].signal.aborted,true);
 f.grant();c.invalidate();reads[1].resolve(pixels());await settle();assert.equal(c.getView('b'),null);assert.equal(reads.length,2);
 c.open('b',ref('b.png'));await settle();assert.equal(reads.length,3);reads[2].resolve(pixels());await settle();
});
test('IMG02-05 cumulative encoded reservations fail closed rather than evict live resources',async()=>{
 const {c,reads}=fixture({encodedBytes:8});c.open('a',ref());await settle();reads[0].resolve(pixels());await settle();
 c.open('b',ref('b.png'));await settle();assert.equal(reads.length,1);assert.equal(c.getView('b')?.error,'encoded-budget');
 assert.equal(c.getView('a')?.status,'ready');c.close('a');c.close('b');c.open('b',ref('b.png'));await settle();
 reads[1].resolve(pixels());await settle();assert.equal(c.getView('b')?.status,'ready');
});
test('IMG02-06 invalid bytes including oversized backing storage are rejected',async()=>{
 const {c,reads}=fixture();c.open('a',ref());await settle();reads[0].resolve(new Uint8Array(9));await settle();
 assert.equal(c.getView('a')?.error,'invalid-bytes');c.close('a');c.open('a',ref());await settle();
 reads[1].resolve(new Uint8Array(12).subarray(0,4));await settle();assert.equal(c.getView('a')?.error,'invalid-bytes');
 assert.equal(c.stats().encoded,0);
});
test('IMG02-07 per-image and per-view aggregate pixel budgets reject before renderer access',async()=>{
 const {c,reads}=fixture({totalPixels:16});c.open('a',ref());await settle();reads[0].resolve(pixels(5,5));await settle();
 assert.equal(c.getView('a')?.error,'invalid-dimensions');assert.equal(c.getView('a')?.bytes,undefined);
 c.close('a');c.open('a',ref());await settle();reads[1].resolve(pixels(3,3));await settle();
 assert.equal(c.open('b',ref()),'pixel-budget');assert.equal(c.getView('b'),null);
 c.open('b',ref('b.png'));await settle();reads[2].resolve(pixels(3,3));await settle();
 assert.equal(c.getView('b')?.error,'pixel-budget');assert.equal(c.stats().pixels,9);
});
test('IMG02-08 queued sharing charges all views on completion, failure releases reservation',async()=>{
 const {c,reads}=fixture({totalPixels:16});c.open('a',ref());c.open('b',ref());await settle();
 reads[0].resolve(pixels(3,3));await settle();assert.equal(c.getView('a')?.error,'pixel-budget');
 assert.equal(c.getView('b')?.bytes,undefined);assert.equal(c.stats().reserved,0);assert.equal(c.stats().encoded,0);
});
test('IMG02-09 view cap, explicit retry, disposal and listener cleanup',async()=>{
 const {c,reads}=fixture({views:1});let changes=0;const stop=c.subscribe(()=>changes++);
 c.open('a',ref());assert.equal(c.open('a',ref('other.png')),'already-open');assert.equal(c.open('b',ref()),'view-limit');
 await settle();reads[0].reject(Error('sensitive detail'));await settle();assert.equal(c.getView('a')?.error,'read-failed');
 c.close('a');c.open('b',ref());await settle();stop();const prev=changes;c.dispose();reads[1].resolve(pixels());await settle();
 assert.equal(changes,prev);assert.equal(c.stats().views,0);assert.equal(c.stats().active,0);assert.equal(c.open('c',ref()),'denied');
});
