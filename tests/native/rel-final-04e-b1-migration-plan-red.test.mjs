/**
 * 04E-B1 frozen contract, E06 first slice. Only real baseline primitives in CONTROL.
 * Missing planned module/export is explicitly CAPABILITY_ABSENT, not a behavioral failure.
 * No test-only implementation of migration, no production wiring or source deletion.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {MARKS_MOVING_KEY as journal, MARKS_MOVING_CORRUPT_KEY as quarantine,
 MARKS_LAST_KEY as pointer, MAX_CHAIN, unsavedMarkKey, digestOf, identityOf,
 readUnsavedMarks, readMoving, writeMarksRecord, writePointer, upsertMovingEntry}
 from '../../apps/shell/src/state/unsaved-marks.ts';
import {collectMarkSources} from '../../apps/shell/src/state/unsaved-mark-plan.ts';
const moduleUrl=new URL('../../apps/shell/src/state/unsaved-mark-migration-plan.ts',import.meta.url);
async function migration(){
 assert.ok(existsSync(moduleUrl),'B1_CAPABILITY_ABSENT: unsaved-mark-migration-plan.ts');
 const api=await import(moduleUrl.href);
 for(const name of ['verifyDelivery','resolveMigrationChain','planMarksMigration'])
   assert.equal(typeof api[name],'function','B1_CAPABILITY_ABSENT: '+name);
 return api;
}
const key=i=>i.toString(16).padStart(64,'0');
const A=key(1),B=key(2),C=key(3),D=key(4), at='2026-12-02T00:00:00.000Z';
const m=(path,projectId=null)=>({projectId,path});
const a=m('a.md'),b=m('b.md'),fresh=m('fresh.md'),other=m('other.md');
const raw=(k,marks=[],carry=[],txn=null,degraded=false)=>JSON.stringify({
 version:1,workspaceKey:k,savedAt:at,marks,carry,degraded,commit:{txn,digest:digestOf(marks,carry,degraded)}
});
const edge=(from=A,to=B,over={})=>({txn:'t1',kind:'move',from,to,ts:at,digest:digestOf([a,b],[],false),attempts:0,phase:'planned',degraded:false,...over});
const jraw=entries=>JSON.stringify({version:1,savedAt:at,entries});
class Storage {
 constructor(entries=[]){this.map=new Map(entries);this.ops=[];this.reads=[];this.unavailable=new Set();}
 getItem(k){this.reads.push(k);if(this.unavailable.has(k))throw Error('injected read');return this.map.get(k)??null;}
 setItem(k,v){this.ops.push(['set',k]);this.map.set(k,v);}
 removeItem(k){this.ops.push(['remove',k]);this.map.delete(k);}
}
const setRecord=(s,k,marks=[],carry=[],txn=null)=>s.map.set(unsavedMarkKey(k),raw(k,marks,carry,txn));
const setJournal=(s,entries)=>s.map.set(journal,jraw(entries));
const ids=marks=>marks.map(identityOf).sort();
const preserved=(s,before)=>{assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);};
const hint=(path,projectId=null,mode='live')=>({...m(path,projectId),mode});
const tab=(path,over={})=>({...hint(path),dirty:false,saving:false,documentState:'CLEAN',...over});
const batch=(workspaceKey,tabs=[])=>({workspaceKey,tabs});
const emptyPort=()=>({unsavedHints:()=>[],unclaimedBatch:()=>batch(null),pendingBatch:()=>batch(null),adoptedCarryBatch:()=>batch(null)});
const args=(storage,over={})=>({storage,from:A,to:B,entryTxn:null,state:{mode:'live',workspaceKey:B,workspaceMode:'legacy',tabs:[]},port:emptyPort(),alive:{kind:'trusted',ids:new Set(['p'])},...over});
const fixture=()=>{const s=new Storage();setRecord(s,A,[a]);setRecord(s,B,[b]);return s;};
test('CONTROL B1-01 actual storage validates target identity and digest',()=>{
 const s=fixture();setRecord(s,B,[a,b],[],'t1');assert.equal(readUnsavedMarks(s,B).kind,'present');
 const tampered=JSON.parse(s.map.get(unsavedMarkKey(B)));tampered.marks=[other];s.map.set(unsavedMarkKey(B),JSON.stringify(tampered));
 assert.equal(readUnsavedMarks(s,B).kind,'invalid');assert.deepEqual(s.ops,[]);
});
test('CONTROL B1-02 existing log rejects conflicting unfinished direction and keeps first raw',()=>{
 const s=fixture();assert.equal(upsertMovingEntry(s,edge()),true);const before=s.map.get(journal);
 assert.equal(upsertMovingEntry(s,edge(A,B,{txn:'t2'})),false);assert.equal(s.map.get(journal),before);
 assert.equal(readMoving(s).kind,'present');
});
test('CONTROL B1-03 existing record/pointer primitives preserve source and keep empty transaction target',()=>{
 const s=fixture();assert.equal(upsertMovingEntry(s,edge(A,B,{digest:digestOf([],[],false)})),true);
 const source=s.map.get(unsavedMarkKey(A));
 const result=writeMarksRecord(s,B,{marks:[],carry:[],degraded:false},{txn:'t1',keepEmpty:true});
 assert.equal(result.ok,true);assert.equal(result.removed,false);
 assert.equal(writePointer(s,B,result.digest),true);assert.equal(s.map.get(unsavedMarkKey(A)),source);
 assert.equal(readUnsavedMarks(s,B).kind,'present');
});
test('CONTROL B1-04 current source collector independently binds pending and unclaimed keys',()=>{
 const port={unsavedHints:()=>[],unclaimedBatch:()=>batch(B,[tab('u.md',{hadUnsavedChanges:true})]),pendingBatch:()=>batch(C,[tab('foreign.md',{hadUnsavedChanges:true})])};
 const r=collectMarkSources({workspaceKey:B,tabs:[]},port);assert.deepEqual(ids(r.historical),ids([m('u.md')]));
});
test('RED B1-01 verifyDelivery needs current target digest AND compatible txn, never phase alone (T76/T77)',async()=>{
 const api=await migration();const s=fixture();const e=edge();
 for(const [marks,txn,expected] of [[[a,b],'t1',true],[[a,b],null,true],[[a,b],'wrong',false],[[b],'t1',false]]){
   setRecord(s,B,marks,[],txn);const before=new Map(s.map);
   assert.equal(api.verifyDelivery(s,e),expected);preserved(s,before);
 }
 assert.equal(api.verifyDelivery(s,{...e,digest:null}),false);
 s.unavailable.add(unsavedMarkKey(B));assert.equal(api.verifyDelivery(s,e),false);
});
test('RED B1-02 chain distinguishes no edge and verified prefix from wrong digest (T70)',async()=>{
 const api=await migration();const s=new Storage();setRecord(s,B,[b]);setRecord(s,C,[other],[],'t2');
 let before=new Map(s.map);assert.deepEqual(api.resolveMigrationChain(s,A),{ok:false,reason:'no-edge'});preserved(s,before);
 setJournal(s,[edge(A,B,{phase:'done'}),edge(B,C,{txn:'t2'})]);before=new Map(s.map);
 const r=api.resolveMigrationChain(s,A);assert.equal(r.ok,true);assert.equal(r.terminalKey,B);assert.equal(r.stop,'broken');assert.equal(r.hops.length,1);preserved(s,before);
});
test('RED B1-03 chain rejects ambiguous successors and unreadable/locked next hop, including prefix',async()=>{
 const api=await migration();
 for(const variant of ['ambiguous','unavailable','locked']){
  const s=new Storage();setRecord(s,B,[b]);setRecord(s,C,[other]);
  setJournal(s,[edge(A,B,{phase:'done'}),edge(B,C,{txn:'t2'}),...(variant==='ambiguous'?[edge(B,D,{txn:'t3'})]:[])]);
  if(variant==='unavailable')s.unavailable.add(unsavedMarkKey(C));
  if(variant==='locked')s.map.set(unsavedMarkKey(C),JSON.stringify({...JSON.parse(raw(C,[other])),version:2}));
  const before=new Map(s.map);assert.deepEqual(api.resolveMigrationChain(s,A),{ok:false,reason:variant==='ambiguous'?'ambiguous':'unreadable'});preserved(s,before);
 }
});
test('RED B1-04 exactly 12 hops vs 13, no read of 13th target (T80)',async()=>{
 const api=await migration();
 // Synthetic valid raw journal; normal global tombstone pruning is separate.
 for(const n of [11,MAX_CHAIN,MAX_CHAIN+1]){
  const s=new Storage();const edges=Array.from({length:n},(_,i)=>edge(key(i+10),key(i+11),{txn:'hop-'+i,phase:'done'}));
  setJournal(s,edges);setRecord(s,key(n+10),[b]);const before=new Map(s.map);
  const r=api.resolveMigrationChain(s,key(10));assert.equal(r.ok,true);assert.equal(r.hops.length,Math.min(n,MAX_CHAIN));assert.equal(r.terminalKey,key(10+Math.min(n,MAX_CHAIN)));
  assert.equal(r.stop,n>MAX_CHAIN?'truncated':'end');assert.equal(r.truncated,n>MAX_CHAIN);
  if(n>MAX_CHAIN)assert.ok(!s.reads.includes(unsavedMarkKey(key(n+10))));
  preserved(s,before);
 }
});
test('RED B1-05 repeated direction selects active edge, historical return and cycle do not overclaim (T89)',async()=>{
 const api=await migration();const s=new Storage();setRecord(s,B,[a,b],[],'t2');
 setJournal(s,[edge(A,B,{phase:'done'}),edge(A,B,{txn:'t2'})]);let before=new Map(s.map);
 const r=api.resolveMigrationChain(s,A);assert.equal(r.ok,true);assert.equal(r.hops[0].txn,'t2');preserved(s,before);
 const c=new Storage();setRecord(c,A,[a,b]);setRecord(c,B,[a,b]);setJournal(c,[edge(A,B),edge(B,A,{txn:'t2'})]);before=new Map(c.map);
 const cycle=api.resolveMigrationChain(c,A);assert.equal(cycle.ok,true);assert.equal(cycle.stop,'cycle');assert.equal(cycle.terminalKey,B);assert.equal(cycle.hops.length,1);preserved(c,before);
});
test('RED B1-06 quarantine and bad/future journal never produce cross-key chain evidence',async()=>{
 const api=await migration();
 for(const variant of ['quarantine','parse','future','unavailable']){
  const s=fixture();setJournal(s,[edge()]);setRecord(s,B,[a,b],[],'t1');
  if(variant==='quarantine')s.map.set(quarantine,'{broken');
  if(variant==='parse')s.map.set(journal,'{bad');
  if(variant==='future')s.map.set(journal,JSON.stringify({version:2,entries:[],savedAt:at}));
  if(variant==='unavailable')s.unavailable.add(journal);
  const before=new Map(s.map),r=api.resolveMigrationChain(s,A);
  assert.equal(r.ok,false);assert.equal(r.reason,variant==='quarantine'?'quarantined':'journal-unreadable');preserved(s,before);
 }
});
test('RED B1-07 seven sources, dedupe, independent bound batches and no foreign claims',async()=>{
 const api=await migration();const s=fixture();setRecord(s,A,[a],[m('carry-a.md','p')]);setRecord(s,B,[b],[m('carry-b.md','p')]);setRecord(s,C,[other]);
 const port={unsavedHints:()=>[batch(B,[hint('hint.md'),hint('a.md')]),batch(C,[hint('foreign.md')])],
  unclaimedBatch:()=>batch(A,[tab('unclaimed.md',{hadUnsavedChanges:true}),tab('clean.md')]),
  pendingBatch:()=>batch(A,[tab('pending.md',{hadUnsavedChanges:true})]),
  adoptedCarryBatch:()=>batch(B,[m('adopted.md','p')])};
 const expected=[a,b,fresh,m('hint.md'),m('unclaimed.md'),m('pending.md'),m('carry-a.md','p'),m('carry-b.md','p'),m('adopted.md','p')];
 const before=new Map(s.map);
 const r=api.planMarksMigration(args(s,{port,state:{mode:'live',workspaceKey:B,workspaceMode:'legacy',tabs:[tab('fresh.md',{dirty:true}),tab('demo.md',{dirty:true,mode:'demo'})]}}));
 assert.equal(r.ok,true);assert.deepEqual(ids([...r.plan.marks,...r.plan.carry]),ids(expected));assert.equal(r.plan.sourceCount,expected.length);
 assert.equal(r.plan.retention.complete,true);assert.equal(r.plan.digest,digestOf(r.plan.marks,r.plan.carry,r.plan.presentationDegraded));preserved(s,before);
 const mixed={...port,pendingBatch:()=>batch(C,[tab('foreign.md',{hadUnsavedChanges:true})]),adoptedCarryBatch:()=>batch(C,[m('foreign-carry.md','p')])};
 const rr=api.planMarksMigration(args(s,{port:mixed}));assert.equal(rr.ok,true);
 assert.ok(!rr.plan.marks.concat(rr.plan.carry).some(x=>x.path.startsWith('foreign')));preserved(s,before);
});
test('RED B1-08 preflight rejects unreadable source/target/pointer, bad identity, demo and unknown membership',async()=>{
 const api=await migration();
 for(const [k,reason] of [[unsavedMarkKey(A),'source-unreadable'],[unsavedMarkKey(B),'target-unreadable'],[pointer,'pointer-unreadable']]){
  const s=fixture();s.unavailable.add(k);const before=new Map(s.map);
  assert.deepEqual(api.planMarksMigration(args(s)),{ok:false,reason});preserved(s,before);
 }
 const s=fixture();const before=new Map(s.map);
 for(const over of [{from:B},{state:{mode:'demo',workspaceKey:B,workspaceMode:'legacy',tabs:[]}},{state:{mode:'live',workspaceKey:C,workspaceMode:'legacy',tabs:[]}}]){
  assert.equal(api.planMarksMigration(args(s,over)).ok,false);preserved(s,before);
 }
 setRecord(s,A,[m('p.md','p')]);const b0=new Map(s.map);
 assert.equal(api.planMarksMigration(args(s,{state:{mode:'live',workspaceKey:B,workspaceMode:'multi',tabs:[]},alive:{kind:'unknown',reason:'loading'}})).ok,false);preserved(s,b0);
});
test('RED B1-09 suppression requires actual matching log + target + all old source identities (new source cannot disappear)',async()=>{
 const api=await migration();const s=fixture();setRecord(s,B,[a,b],[],'t1');setJournal(s,[edge()]);let before=new Map(s.map);
 const r=api.planMarksMigration(args(s,{entryTxn:'t1'}));assert.equal(r.ok,true);assert.equal(r.plan.fromSuppressed,true);preserved(s,before);
 setRecord(s,A,[a,fresh]);before=new Map(s.map);
 const changed=api.planMarksMigration(args(s,{entryTxn:'t1'}));assert.equal(changed.ok,true);assert.equal(changed.plan.fromSuppressed,false);
 assert.ok(changed.plan.marks.some(x=>identityOf(x)===identityOf(fresh)));preserved(s,before);
 assert.equal(api.planMarksMigration(args(s,{entryTxn:'missing'})).ok,false);preserved(s,before);
});
test('RED B1-10 capacity refusal, port failure and quarantined plan cannot become executable empty plan',async()=>{
 const api=await migration();const s=fixture();
 setRecord(s,A,Array.from({length:180},(_,i)=>m('old-'+i+'.md')));let before=new Map(s.map);
 assert.equal(api.planMarksMigration(args(s)).ok,false);preserved(s,before);
 setRecord(s,A,[a]);before=new Map(s.map);
 const port={...emptyPort(),pendingBatch(){throw Error('injected port failure');}};
 assert.equal(api.planMarksMigration(args(s,{port})).ok,false);preserved(s,before);
 s.map.set(quarantine,'{bad');before=new Map(s.map);assert.equal(api.planMarksMigration(args(s)).ok,false);preserved(s,before);
});
