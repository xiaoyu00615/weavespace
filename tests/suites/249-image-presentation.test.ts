import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CENTER_PAN,panFromScroll,scrollFromPan,validZoom,validPan} from '../../plugins/image-viewer/tools/presentation-model.ts';
import {createImagePresentationLink,presentationLinkOf} from '../../plugins/image-viewer/tools/presentation-link.ts';
import {renderViewerSafely} from '../../apps/shell/src/capabilities/safe-render.ts';
import type {ViewerRenderInput} from '../../packages/contracts/types.ts';
const metrics={scrollLeft:200,scrollTop:100,scrollWidth:1000,scrollHeight:600,clientWidth:200,clientHeight:200};
test('IMG06-01 normalized pan maps different image and viewport sizes',()=>{
 const p=panFromScroll(metrics);assert.deepEqual(p,{x:.25,y:.25});
 assert.deepEqual(scrollFromPan({...metrics,scrollWidth:2200,scrollHeight:1000},p),{left:500,top:200});
 assert.deepEqual(panFromScroll({...metrics,scrollLeft:-10,scrollTop:900}),{x:0,y:1});
});
test('IMG06-02 fit or hidden viewport preserves latent normalized position',()=>{
 assert.deepEqual(panFromScroll({...metrics,clientWidth:1000,clientHeight:600},CENTER_PAN),CENTER_PAN);
 assert.deepEqual(panFromScroll({...metrics,clientWidth:0,clientHeight:0},{x:.2,y:.7}),{x:.2,y:.7});
 assert.equal(validZoom(null),true);assert.equal(validZoom(8),true);assert.equal(validZoom(NaN),false);assert.equal(validZoom(9),false);
 assert.equal(validPan({x:Infinity,y:0}),false);assert.equal(validPan({x:-.1,y:0}),false);
});
test('IMG06-03 explicit opt-in, no sender echo, no replay on joining, cleanup',()=>{
 const link=createImagePresentationLink(),a={},b={},c={},seen:string[]=[];
 const stop=link.join(a,()=>seen.push('a'));
 link.publish(a,{kind:'zoom',zoom:1.25});assert.equal(seen.length,0);
 const off=link.join(b,e=>seen.push('b:'+e.kind));
 link.publish(c,{kind:'zoom',zoom:1});assert.equal(seen.length,0);
 link.publish(a,{kind:'zoom',zoom:1.25});assert.deepEqual(seen,['b:zoom']);
 off();link.publish(a,{kind:'pan',pan:{x:.2,y:.3}});assert.deepEqual(seen,['b:zoom']);stop();
});
test('IMG06-04 invalid messages rejected, scope isolation and stale cleanup',()=>{
 const scope={},a={},b={},link=presentationLinkOf(scope);assert.equal(link,presentationLinkOf(scope));assert.notEqual(link,presentationLinkOf({}));
 let received=0;const old=link.join(b,()=>{throw Error('obsolete')});
 link.join(b,()=>received++);old();link.join(a,()=>{});
 link.publish(a,{kind:'zoom',zoom:Infinity});link.publish(a,{kind:'pan',pan:{x:2,y:0}});assert.equal(received,0);
 link.publish(a,{kind:'pan',pan:{x:.4,y:.5}});assert.equal(received,1);
});
test('IMG06-05 generic scope is passed only to opted-in binary viewer',()=>{
 const scope={},bytes=new Uint8Array([1]);let input:ViewerRenderInput|undefined;
 const render=(i:ViewerRenderInput)=>{input=i;return null;};
 renderViewerSafely({acceptsBytes:true,render},{content:'',path:'a.png',bytes,presentationScope:scope});
 assert.equal(input?.presentationScope,undefined);
 renderViewerSafely({acceptsBytes:true,acceptsPresentationScope:true,render},{content:'',path:'a.png',bytes,presentationScope:scope});
 assert.equal(input?.presentationScope,scope);
 renderViewerSafely({acceptsPresentationScope:true,render},{content:'text',path:'a.md',presentationScope:scope});
 assert.equal(input?.presentationScope,undefined);
});
