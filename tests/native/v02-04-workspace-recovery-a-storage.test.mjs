/**
 * V0.2-04E-A: isolated quarantine monotone record-write capability.
 * Exercises the exact storage APIs, refusal controls, failure paths and restart behavior.
 * The frozen first-RED baseline remains in v02-04-workspace-recovery-red.test.mjs.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MARKS_LAST_KEY, MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY,
  MAX_MARK_ENTRIES, unsavedMarkKey, digestOf, identityOf, planRecordWrite,
  writeMarksRecord, writeMarksForAutosave, writePointer, deleteUnsavedMarks, readUnsavedMarks,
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
  constructor(entries){this.map=new Map(entries);this.ops=[];this.unavailable=new Set();this.quota=false;this.silent=false;this.readCounts=new Map();this.beforeRead=()=>{};this.afterSet=()=>{};}
  getItem(k){const n=(this.readCounts.get(k)??0)+1;this.readCounts.set(k,n);this.beforeRead(k,n);if(this.unavailable.has(k))throw Error('injected get');return this.map.get(k)??null;}
  setItem(k,v){this.ops.push(['set',k]);if(this.quota&&k===key)throw Object.assign(Error('injected quota'),{name:'QuotaExceededError'});if(!(this.silent&&k===key))this.map.set(k,v);this.afterSet(k);}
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
  s.ops=[];s.readCounts.clear();return s;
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
test('GREEN E01 repaired quarantine permits explicit monotone record-only addition (T90)',()=>{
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
test('GREEN E04 real quota failure on eligible record-only write is reported, old bytes intact',()=>{
  const s=fixture(),before=new Map(s.map);s.quota=true;
  const r=writeMarksRecord(s,K,payload(),policy);
  assert.equal(r.ok,false);assert.equal(r.reason,'quota','E04 expected quota after eligible plan');
  assert.equal(r.wroteRecord,false);assert.deepEqual(s.ops,[['set',key]]);assert.deepEqual(s.map,before);
});
test('GREEN E04 silent storage write fails readback without touching pointer or sample',()=>{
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
test('GREEN E05 explicit monotone policy preserves isolation across successive writes and restart',()=>{
  const s=fixture(),before=new Map(s.map);
  const a=writeMarksRecord(s,K,payload(),policy);
  assert.equal(a.ok,true,'E05 expected first eligible addition');assertWritten(s,before,[old,carry,fresh]);
  const next=new Storage(s.map),nextBefore=new Map(next.map),more=m(null,'next.md');
  const b=writeMarksRecord(next,K,payload([old,fresh,more]),policy);
  assert.equal(b.ok,true);assertWritten(next,nextBefore,[old,carry,fresh,more]);
  next.ops=[];refuse(next,payload([old,more]));
});


const isolatedPolicy={txn:null,quarantinePolicy:'monotone-record-only'};
test('A01 opt-in is record-only; autosave and unknown/healthy opt-in stay refused',()=>{
  const s=fixture(),before=new Map(s.map);
  const a=writeMarksForAutosave(s,K,payload(),undefined,isolatedPolicy);
  assert.equal(a.record.ok,false);assert.equal(a.record.reason,'guarded');
  assert.equal(a.pointer,'untouched');assert.equal(a.pointerWrites,0);
  const unknown=writeMarksRecord(s,K,payload(),{...isolatedPolicy,quarantinePolicy:'unknown'});
  assert.equal(unknown.ok,false);assert.equal(unknown.reason,'guarded');
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
  s.map.delete(MARKS_MOVING_CORRUPT_KEY);const healthy=new Map(s.map);
  const noQuarantine=writeMarksRecord(s,K,payload(),isolatedPolicy);
  assert.equal(noQuarantine.ok,false);assert.equal(noQuarantine.reason,'guarded');
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,healthy);
});

test('A02 active journal, future sample and valid sample all refuse the isolated opt-in',()=>{
  for(const variant of ['active','future','valid']){
    const s=fixture();
    if(variant==='active')s.map.set(MARKS_MOVING_KEY,JSON.stringify({version:1,savedAt:at,entries:[{
      txn:'t1',kind:'move',from:K,to:'c'.repeat(64),ts:at,digest:null,attempts:0,phase:'planned',degraded:false
    }]}));
    if(variant==='future')s.map.set(MARKS_MOVING_CORRUPT_KEY,JSON.stringify({version:2,savedAt:at,entries:[]}));
    if(variant==='valid')s.map.set(MARKS_MOVING_CORRUPT_KEY,JSON.stringify({version:1,savedAt:at,entries:[]}));
    const before=new Map(s.map);
    const r=writeMarksRecord(s,K,payload(),isolatedPolicy);
    assert.equal(r.ok,false);assert.equal(r.wroteRecord,false);
    assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
  }
});

test('A03 observable precommit record, quarantine-sample or journal change refuses without overwrite',()=>{
  for(const target of [key,MARKS_MOVING_CORRUPT_KEY,MARKS_MOVING_KEY]){
    const s=fixture();
    const replacement=target===key?raw(K,[old,m(null,'external.md')],[carry]):'external bytes';
    s.beforeRead=(k,n)=>{if(k===target&&n===2)s.map.set(k,replacement);};
    const r=writeMarksRecord(s,K,payload(),isolatedPolicy);
    assert.equal(r.ok,false);assert.equal(r.wroteRecord,false);
    assert.equal(r.reason,'guarded');
    assert.deepEqual(s.ops,[]);assert.equal(s.map.get(target),replacement);
  }
});

test('A04 postcommit isolation-evidence change is unconfirmed; no rollback or pointer write',()=>{
  const s=fixture();
  s.afterSet=k=>{if(k===key)s.map.set(MARKS_MOVING_CORRUPT_KEY,'external sample change');};
  const r=writeMarksRecord(s,K,payload(),isolatedPolicy);
  assert.equal(r.ok,false);assert.equal(r.reason,'verify-failed');assert.equal(r.wroteRecord,true);
  assert.deepEqual(s.ops,[['set',key]]);
  assert.deepEqual(ids(readUnsavedMarks(s,K)),[old,fresh,carry].map(identityOf).sort());
  assert.equal(s.map.get(MARKS_MOVING_CORRUPT_KEY),'external sample change');
  assert.equal(s.map.get(MARKS_LAST_KEY),JSON.stringify({version:1,workspaceKey:K,savedAt:at,digest:digestOf([old],[carry],false),mode:'legacy',projects:[]}));
});

test('A05 byte-identical repeat performs no second write and remains quarantined',()=>{
  const s=fixture();
  assert.equal(writeMarksRecord(s,K,payload(),isolatedPolicy).ok,true);
  const before=new Map(s.map);s.ops.length=0;
  const r=writeMarksRecord(s,K,payload(),isolatedPolicy);
  assert.equal(r.ok,true);assert.equal(r.wroteRecord,false);
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
  assert.equal(readQuarantine(s).raw,damaged);
});

test('A06 monotone refusal has a distinct reason and performs zero writes',()=>{
  const s=fixture(),before=new Map(s.map);
  const r=writeMarksRecord(s,K,payload([fresh]),isolatedPolicy);
  assert.equal(r.ok,false);assert.equal(r.reason,'guarded-monotone');
  assert.equal(r.wroteRecord,false);assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
});


test('A07 proof re-read storage failures fail closed before and after commit',()=>{
  for(const target of [key,MARKS_MOVING_CORRUPT_KEY,MARKS_MOVING_KEY]){
    const s=fixture(),before=new Map(s.map);
    s.beforeRead=(k,n)=>{if(k===target&&n===2)s.unavailable.add(k);};
    const r=writeMarksRecord(s,K,payload(),isolatedPolicy);
    assert.equal(r.ok,false);assert.equal(r.reason,'guarded');
    assert.equal(r.wroteRecord,false);assert.deepEqual(s.ops,[]);
    assert.deepEqual(s.map,before);
  }
  const s=fixture(),before=new Map(s.map);
  s.afterSet=k=>{if(k===key)s.unavailable.add(MARKS_MOVING_CORRUPT_KEY);};
  const r=writeMarksRecord(s,K,payload(),isolatedPolicy);
  assert.equal(r.ok,false);assert.equal(r.reason,'verify-failed');
  assert.equal(r.wroteRecord,true);assert.deepEqual(s.ops,[['set',key]]);
  assert.notEqual(s.map.get(key),before.get(key));
  assert.equal(s.map.get(MARKS_MOVING_CORRUPT_KEY),damaged);
  assert.equal(s.map.get(MARKS_MOVING_KEY),before.get(MARKS_MOVING_KEY));
  assert.equal(s.map.get(MARKS_LAST_KEY),before.get(MARKS_LAST_KEY));
});
