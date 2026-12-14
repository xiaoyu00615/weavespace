import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createQuickComparisonController} from '../../apps/shell/src/resource-views/quick-comparison-controller.ts';
import {loadQuickComparison} from '../../apps/shell/src/resource-views/quick-comparison-load.ts';
import {inspectQuickViewer} from '../../apps/shell/src/resource-views/quick-viewer-preflight.ts';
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
  const replacement=replace?c.open([source('single.png')]):null;
  if(!replace)c.remove();
  // A legacy unabortable source must settle before the queued single read starts.
  release(new ArrayBuffer(8));await pending;await replacement;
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

const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
function held(name:string,started:string[]){
 let release!:()=>void;
 const result=new Promise<ArrayBuffer>(resolve=>{release=()=>resolve(new ArrayBuffer(8));});
 return {input:{name,size:8,read:()=>{started.push(name);return result;}},release};
}
test('IMG08A-01 latest batch waits for actual old read settlement; intermediate batch never reads',async()=>{
 const c=createQuickComparisonController(),started:string[]=[];
 const a=held('a.png',started),b=held('b.png',started),d=held('d.png',started);
 const first=c.compare([a.input,source('a2.png')],inspect);
 const middle=c.compare([b.input,source('b2.png')],inspect);
 const latest=c.compare([d.input,source('d2.png')],inspect);
 try{
  await turn();assert.deepEqual(started,['a.png']);
  a.release();await turn();assert.deepEqual(started,['a.png','d.png']);
  d.release();await latest;assert.deepEqual(c.getState().comparison?.map(f=>f.name),['d.png','d2.png']);
 }finally{a.release();b.release();d.release();await Promise.all([first,middle,latest]);}
});
test('IMG08A-02 close and single/batch replacement share one outstanding read',async()=>{
 const c=createQuickComparisonController(),started:string[]=[];
 const a=held('single.png',started),b=held('batch.png',started),d=held('last.png',started);
 const first=c.open([a.input]);c.remove();
 const middle=c.compare([b.input,source('other.png')],inspect);
 const latest=c.open([d.input]);
 try{
  await turn();assert.deepEqual(started,['single.png']);assert.equal(c.getState().status,'loading');
  a.release();await turn();assert.deepEqual(started,['single.png','last.png']);
  d.release();await latest;assert.equal(c.getState().file?.name,'last.png');assert.equal(c.getState().comparison,undefined);
 }finally{a.release();b.release();d.release();await Promise.all([first,middle,latest]);}
});
test('IMG08A-03 abortable source receives cancellation; newest read begins only after settlement',async()=>{
 const c=createQuickComparisonController(),started:string[]=[];
 const a=held('abortable.png',started),d=held('next.png',started);
 let signal:AbortSignal|undefined;
 const input={...a.input,readWithSignal:(s:AbortSignal)=>{signal=s;return a.input.read();}};
 const first=c.compare([input,source('other.png')],inspect);
 const latest=c.open([d.input]);
 try{
  await turn();assert.equal(signal?.aborted,true);assert.deepEqual(started,['abortable.png']);
  a.release();await turn();assert.deepEqual(started,['abortable.png','next.png']);
  d.release();await latest;assert.equal(c.getState().file?.name,'next.png');
 }finally{a.release();d.release();await Promise.all([first,latest]);}
});
test('IMG08A-04 local viewer preflight failure is contained; sibling remains usable',()=>{
 const file={name:'a.png',bytes:new Uint8Array(8)};
 assert.equal(inspectQuickViewer({acceptsBytes:true,inspectBytes(){throw Error('private plugin detail');}},file),null);
 assert.deepEqual(inspectQuickViewer({acceptsBytes:true,inspectBytes:inspect},file),{width:100,height:100});
 assert.equal(inspectQuickViewer({acceptsBytes:undefined,inspectBytes:inspect},file),null);
});

test('IMG08A-05 cooperative abort settles and immediately admits latest choice',async()=>{
 const c=createQuickComparisonController();let aborted=false,started=false;
 const a={...source(),readWithSignal:(signal:AbortSignal)=>new Promise<ArrayBuffer>((_resolve,reject)=>{
  started=true;signal.addEventListener('abort',()=>{aborted=true;reject(Error('cancelled'));},{once:true});
 })};
 const old=c.compare([a,source('b.png')],inspect);assert.equal(started,true);
 const latest=await c.open([source('latest.png')]);await old;
 assert.equal(aborted,true);assert.equal(latest.status,'ready');assert.equal(c.getState().file?.name,'latest.png');
});
test('IMG08A-06 queued selection cancelled by close never reads or revives',async()=>{
 const c=createQuickComparisonController(),started:string[]=[];
 const a=held('first.png',started),b=held('queued.png',started);
 const first=c.compare([a.input,source('second.png')],inspect);
 const queued=c.open([b.input]);c.remove();
 try{
  await queued;assert.equal(c.getState().status,'empty');assert.deepEqual(started,['first.png']);
  a.release();await first;assert.deepEqual(started,['first.png']);assert.equal(c.getState().status,'empty');
 }finally{a.release();b.release();await Promise.all([first,queued]);}
});
