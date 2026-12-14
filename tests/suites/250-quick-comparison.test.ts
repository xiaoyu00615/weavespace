import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createQuickComparisonController} from '../../apps/shell/src/resource-views/quick-comparison-controller.ts';
import {loadQuickComparison} from '../../apps/shell/src/resource-views/quick-comparison-load.ts';
import type {QuickFileSource} from '../../apps/shell/src/state/quick-file.ts';
const inspect=()=>({width:100,height:100});
const source=(name='a.png',size=8):QuickFileSource=>({name,size,read:async()=>new ArrayBuffer(size)});
test('IMG07A-01 explicit local batch remains independent, old single entry still rejects multi',async()=>{
 const c=createQuickComparisonController(),files=[source(),source('b.jpg')];
 assert.equal((await c.open(files)).status,'error');
 const s=await c.compare(files,inspect);
 assert.equal(s.status,'ready');assert.equal(s.comparison?.length,2);
 for(const f of s.comparison??[]){assert.equal(f.content,'');assert.equal('projectId' in f,false);assert.equal('path' in f,false);assert.equal('sessionId' in f,false);}
 assert.equal(c.deactivate().active,false);assert.equal(c.activate().active,true);
 assert.equal(c.remove().file,null);
});
test('IMG07A-02 2–4 count, type, declared aggregate limit checked before reads',async()=>{
 let reads=0;const big={name:'big.png',size:16*1024*1024,read:async()=>{reads++;return new ArrayBuffer(0);}};
 for(const entries of [[big],[big,big,big],[big,source('notes.md')],Array.from({length:5},()=>big)]){
  assert.equal((await loadQuickComparison(entries,inspect,()=>true)).ok,false);
 }
 assert.equal(reads,0);
});
test('IMG07A-03 invalid size, dimensions and aggregate pixels reject complete batch',async()=>{
 const a=source(),b=source('b.png');
 assert.equal((await loadQuickComparison([a,{...b,size:7}],inspect,()=>true)).ok,false);
 assert.equal((await loadQuickComparison([a,b],()=>null,()=>true)).ok,false);
 assert.equal((await loadQuickComparison([a,b],()=>({width:6000,height:6000}),()=>true)).ok,false);
});
test('IMG07A-04 late batch cannot revive after remove or new single selection',async()=>{
 const c=createQuickComparisonController();
 for(const replace of [false,true]){
  let release!:(bytes:ArrayBuffer)=>void;
  const slow={...source(),read:()=>new Promise<ArrayBuffer>(r=>{release=r;})};
  const pending=c.compare([slow,source('b.png')],inspect);
  if(replace)await c.open([source('single.png')]);else c.remove();
  release(new ArrayBuffer(8));await pending;
  assert.equal(c.getState().comparison,undefined);assert.equal(c.getState().file?.name,replace?'single.png':undefined);
 }
});
test('IMG07A-05 removal of loading comparison and inspector revocation fail closed',async()=>{
 const c=createQuickComparisonController();let release!:(bytes:ArrayBuffer)=>void;
 const p=c.compare([{...source(),read:()=>new Promise<ArrayBuffer>(r=>{release=r;})},source('b.png')],inspect);
 c.deactivate();release(new ArrayBuffer(8));await p;assert.equal(c.getState().status,'empty');
 let inspected=0;const s=await c.compare([source(),source('b.png')],()=>++inspected>2?null:inspect());
 assert.equal(s.status,'error');assert.equal(s.file,null);assert.equal(s.comparison,undefined);
});
