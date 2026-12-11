/**
 * Frozen V0.2-04 PRE/RED baseline, captured against fixed parent
 * e5e614401ce55a871fc4f8e3266d236b625dc1fb.
 * RED selectors are historical evidence and must not be rerun against the later 04E-A implementation.
 * The current workflow runs only the unchanged CONTROL subset from this file.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MARKS_LAST_KEY, MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY,
  MAX_MARK_ENTRIES, unsavedMarkKey, digestOf, identityOf, planRecordWrite,
  writeMarksRecord, writePointer, deleteUnsavedMarks, readUnsavedMarks,
  readMoving, readQuarantine, repairJournal } from '../../apps/shell/src/state/unsaved-marks.ts';
import { captureMarkReceipt, consumeConfirmedMark } from '../../apps/shell/src/state/unsaved-mark-consumption.ts';

const K='a'.repeat(64), F='b'.repeat(64), key=unsavedMarkKey(K), foreign=unsavedMarkKey(F);
const at='2026-12-02T00:00:00.000Z', damaged='{"entries":';
const m=(projectId,path)=>({projectId,path});
const old=m(null,'old.md'), carry=m('p','carry.md'), fresh=m(null,'new.md');
const policy={txn:null,quarantinePolicy:'monotone-record-only'};
const payload=(marks=[old,fresh], carried=[carry], degraded=false, extra={})=>({marks,carry:carried,degraded,...extra});
const raw=(k,marks,carried=[],txn=null,degraded=false)=>JSON.stringify({
  version:1,workspaceKey:k,savedAt:at,marks,carry:carried,degraded,
  commit:{txn,digest:digestOf(marks,carried,degraded)}
});
class Storage {
  constructor(entries){this.map=new Map(entries);this.ops=[];this.unavailable=new Set();this.quota=false;this.silent=false;}
  getItem(k){if(this.unavailable.has(k))throw Error('injected get');return this.map.get(k)??null;}
  setItem(k,v){this.ops.push(['set',k]);if(this.quota&&k===key)throw Object.assign(Error('injected quota'),{name:'QuotaExceededError'});if(!(this.silent&&k===key))this.map.set(k,v);}
  removeItem(k){this.ops.push(['remove',k]);this.map.delete(k);}
}
function fixture({repaired=true,txn=null}={}){
  const s=new Storage([[key,raw(K,[old],[carry],txn)],[foreign,raw(F,[m(null,'foreign.md')])],
    [MARKS_LAST_KEY,JSON.stringify({version:1,workspaceKey:K,savedAt:at,digest:digestOf([old],[carry],false),mode:'legacy',projects:[]})],
    [MARKS_MOVING_KEY,damaged],['ws:workspace:v1:record:'+K,'untouched V1 sentinel']]);
  if(repaired){
    assert.deepEqual(repairJournal(s,damaged),{ok:true,quarantined:true});
    assert.equal(readQuarantine(s).raw,damaged);
    const j=readMoving(s);assert.equal(j.kind,'present');assert.deepEqual(j.entries,[]);
  }
  assert.equal(readUnsavedMarks(s,K).kind,'present');
  s.ops=[];return s;
}
const ids=r=>[...r.marks,...r.carry].map(identityOf).sort();
function exactNonTarget(s,before){
  assert.deepEqual([...s.map].filter(([k])=>k!==key),[...before].filter(([k])=>k!==key));
}
function refuse(s,p=payload(),o=policy){
  const before=new Map(s.map);const r=writeMarksRecord(s,K,p,o);
  assert.equal(r.ok,false);assert.equal(r.wroteRecord,false);assert.equal(r.removed,false);
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
}
function assertWritten(s,before,expected){
  const read=readUnsavedMarks(s,K);
  assert.equal(read.kind,'present');assert.equal(read.commit.txn,null);assert.equal(read.degraded,false);
  assert.deepEqual(ids(read),expected.map(identityOf).sort());
  assert.deepEqual(s.ops,[['set',key]]);exactNonTarget(s,before);
  assert.equal(readQuarantine(s).raw,damaged);
}
test('RED E01 repaired quarantine permits explicit monotone record-only addition (T90)',()=>{
  const s=fixture(),before=new Map(s.map);
  const planned=planRecordWrite(s,K,payload(),policy);
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
  assert.equal(planned.refused,null,'E01 expected valid monotone plan, baseline refuses guarded');
  assert.equal(planned.removal,false);
  const r=writeMarksRecord(s,K,payload(),policy);
  assert.equal(r.ok,true);assert.equal(r.verified,true);assert.equal(r.removed,false);
  assertWritten(s,before,[old,carry,fresh]);
});
test('CONTROL E01 default path remains fail-closed and healthy ordinary write works',()=>{
  refuse(fixture(),payload(),{txn:null});
  const s=fixture({repaired:false});s.map.delete(MARKS_MOVING_KEY);
  const r=writeMarksRecord(s,K,payload(),{txn:null});
  assert.equal(r.ok,true);assert.equal(r.verified,true);
  assert.deepEqual(ids(readUnsavedMarks(s,K)),[old,carry,fresh].map(identityOf).sort());
});
test('CONTROL E02 equal cardinality replacement and project identity collision refuse',()=>{
  refuse(fixture(),payload([m(null,'replacement.md')]));
  refuse(fixture(),payload([m('other','old.md'),fresh]));
});
test('CONTROL E02 dropping carry, changing degraded or txn, empty keepEmpty refuse',()=>{
  refuse(fixture(),payload([old,fresh],[]));
  refuse(fixture(),payload([old,fresh],[carry],true));
  refuse(fixture(),payload(),{...policy,txn:'other-txn'});
  refuse(fixture(),payload([],[]),{...policy,keepEmpty:true});
  refuse(fixture(),payload([],[]));
});
test('CONTROL E03 transaction-owned record never accepts even a monotone addition',()=>{
  refuse(fixture({txn:'existing-txn'}));
  refuse(fixture({txn:'existing-txn'}),payload(),{...policy,txn:'existing-txn'});
});
test('CONTROL E03 unrepairable journal, sample conflict, unavailable and future version refuse',()=>{
  const bad=fixture({repaired:false});refuse(bad);
  const conflict=fixture();conflict.map.set(MARKS_MOVING_KEY,'different damaged sample');refuse(conflict);
  for(const k of [key,MARKS_MOVING_KEY,MARKS_MOVING_CORRUPT_KEY]){
    const s=fixture();s.unavailable.add(k);refuse(s);
  }
  const future=fixture();future.map.set(MARKS_MOVING_KEY,JSON.stringify({version:2,savedAt:at,entries:[]}));refuse(future);
  const missing=fixture();missing.map.delete(MARKS_MOVING_KEY);refuse(missing);
});
test('CONTROL E03 absent or invalid previous record remains refused under proposed restricted policy',()=>{
  const absent=fixture();absent.map.delete(key);refuse(absent);
  const invalid=fixture();invalid.map.set(key,'{broken record');refuse(invalid);
  const future=fixture();future.map.set(key,JSON.stringify({...JSON.parse(future.map.get(key)),version:2}));refuse(future);
});
test('CONTROL E04 incomplete retention and entry budget refuse without writes',()=>{
  refuse(fixture(),payload([old,fresh],[carry],false,{retention:{lost:1,complete:false}}));
  refuse(fixture(),payload([old,fresh],[carry],false,{counts:{notRetained:1}}));
  refuse(fixture(),payload([old,...Array.from({length:MAX_MARK_ENTRIES},(_,i)=>m(null,'f'+i+'.md'))],[carry]));
});
test('RED E04 real quota failure on eligible record-only write is reported, old bytes intact',()=>{
  const s=fixture(),before=new Map(s.map);s.quota=true;
  const r=writeMarksRecord(s,K,payload(),policy);
  assert.equal(r.ok,false);assert.equal(r.reason,'quota','E04 expected quota after eligible plan');
  assert.equal(r.wroteRecord,false);assert.deepEqual(s.ops,[['set',key]]);assert.deepEqual(s.map,before);
});
test('RED E04 silent storage write fails readback without touching pointer or sample',()=>{
  const s=fixture(),before=new Map(s.map);s.silent=true;
  const r=writeMarksRecord(s,K,payload(),policy);
  assert.equal(r.ok,false);assert.equal(r.reason,'verify-failed','E04 expected verify-failed after eligible plan');
  assert.equal(r.wroteRecord,true);assert.deepEqual(s.ops,[['set',key]]);assert.deepEqual(s.map,before);
});
test('CONTROL E05 quarantine blocks ordinary mutation, consumption, deletion and pointer after restart',()=>{
  const first=fixture(),s=new Storage(first.map);const before=new Map(s.map);
  assert.equal(readQuarantine(s).raw,damaged);assert.equal(readMoving(s).kind,'present');
  refuse(s,payload(),{txn:null});
  assert.equal(consumeConfirmedMark(s,captureMarkReceipt(s,K),old),false);
  assert.equal(deleteUnsavedMarks(s,K,{digest:digestOf([old],[carry],false),txn:null}),false);
  assert.equal(writePointer(s,K,digestOf([old],[carry],false)),false);
  assert.equal(repairJournal(s,damaged).ok,false);
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
});
test('RED E05 explicit monotone policy preserves isolation across successive writes and restart',()=>{
  const s=fixture(),before=new Map(s.map);
  const a=writeMarksRecord(s,K,payload(),policy);
  assert.equal(a.ok,true,'E05 expected first eligible addition');assertWritten(s,before,[old,carry,fresh]);
  const next=new Storage(s.map),nextBefore=new Map(next.map),more=m(null,'next.md');
  const b=writeMarksRecord(next,K,payload([old,fresh,more]),policy);
  assert.equal(b.ok,true);assertWritten(next,nextBefore,[old,carry,fresh,more]);
  next.ops=[];refuse(next,payload([old,more]));
});
