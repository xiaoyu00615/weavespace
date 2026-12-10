import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFileMutationObserver,observeFileMutation} from '../../apps/server/src/file-mutation-observer.ts';
const e={projectId:'p',kind:'save',path:'doc.md'};
test('E01 intent precedes work, receipt follows work, and context is gated throughout',async()=>{
 const calls=[];let o;
 o=createFileMutationObserver({before:event=>{assert.equal(o.canUseContext(),false);calls.push('before');assert.deepEqual(event,e);return 7;},
 after:(event,ticket,result)=>{assert.equal(o.canUseContext(),false);assert.equal(ticket,7);assert.deepEqual(result,{status:'confirmed',committedIdentity:'wsid1:1:2'});calls.push('after');}});
 const result={status:'APPLIED',identity:'wsid1:1:2'};
 assert.equal(await observeFileMutation(o,e,async()=>{calls.push('work');assert.equal(o.canUseContext(),false);return result;},r=>({status:'confirmed',committedIdentity:r.identity})),result);
 assert.deepEqual(calls,['before','work','after']);assert.equal(o.canUseContext(),true);
});
test('E02 failed intent preserves normal operation but permanently gates context',async()=>{
 let calls=0;
 const o=createFileMutationObserver({before(){throw Error('journal unavailable');},after(){assert.fail('no ticket');}});
 assert.equal(await o.run(e,async()=>++calls,()=>({status:'confirmed'})),1);
 assert.equal(o.canUseContext(),false);
 assert.equal(await o.run(e,async()=>++calls,()=>({status:'confirmed'})),2);assert.equal(o.canUseContext(),false);
});
test('E03 failed result observation cannot change confirmed file operation',async()=>{
 const o=createFileMutationObserver({before:()=>1,after(){throw Error('receipt unavailable');}});
 const result={status:'MOVED'};
 assert.equal(await o.run(e,async()=>result,()=>({status:'confirmed'})),result);assert.equal(o.canUseContext(),false);
});
test('E04 underlying error is preserved; observer receives unknown',async()=>{
 const failure=Error('original');let received;
 const o=createFileMutationObserver({before:()=>1,after:(_e,_t,r)=>{received=r;}});
 await assert.rejects(o.run(e,async()=>{throw failure;},()=>{assert.fail('no result');}),err=>err===failure);
 assert.deepEqual(received,{status:'unknown'});assert.equal(o.canUseContext(),true);
});
test('E05 overlapping operations keep context denied until both settle',async()=>{
 const releases=[];
 const o=createFileMutationObserver({before:()=>1,after:()=>{}});
 const work=()=>new Promise(resolve=>releases.push(resolve));
 const a=o.run(e,work,()=>({status:'confirmed'})),b=o.run({...e,path:'b.md'},work,()=>({status:'confirmed'}));
 await Promise.resolve();assert.equal(releases.length,2);assert.equal(o.canUseContext(),false);
 releases[0](1);await a;assert.equal(o.canUseContext(),false);releases[1](2);await b;assert.equal(o.canUseContext(),true);
});
test('E06 uninstalled observer is an exact passthrough',async()=>{
 const result={status:'APPLIED'};
 assert.equal(await observeFileMutation(undefined,e,async()=>result,()=>{assert.fail('no consumer');}),result);
});
