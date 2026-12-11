/**
 * V0.2-04E-B1 PRE/RED: read-only recovery and migration planning capability.
 * Controls freeze existing storage/plan behavior; RED checks the missing read-only API surface.
 * No production code is changed in PRE/RED.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MARKS_MOVING_KEY, MARKS_MOVING_CORRUPT_KEY, digestOf, identityOf,
  unsavedMarkKey, readUnsavedMarks, readMoving, readQuarantine,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import { partitionMarks, planMarkSet } from '../../apps/shell/src/state/unsaved-mark-plan.ts';

const K='a'.repeat(64), F='b'.repeat(64);
const at='2026-12-02T00:00:00.000Z';
const mark=(projectId,path)=>({projectId,path});
const a=mark(null,'a.md'), b=mark('project-b','b.md');
const key=unsavedMarkKey(K);
const rawRecord=(workspaceKey,marks,carry=[],txn=null,degraded=false)=>JSON.stringify({
  version:1,workspaceKey,savedAt:at,marks,carry,degraded,
  commit:{txn,digest:digestOf(marks,carry,degraded)}
});
const validMoving=JSON.stringify({version:1,savedAt:at,entries:[{
  txn:'t1',kind:'move',from:K,to:F,ts:at,digest:digestOf([a],[],false),
  attempts:0,phase:'planned',degraded:false
}]});
class Storage {
  constructor(entries=[]){this.map=new Map(entries);this.ops=[];this.unavailable=new Set();}
  getItem(k){if(this.unavailable.has(k))throw Error('injected read failure');return this.map.get(k)??null;}
  setItem(k,v){this.ops.push(['set',k]);this.map.set(k,v);}
  removeItem(k){this.ops.push(['remove',k]);this.map.delete(k);}
}
const recovery = await import('../../apps/shell/src/state/unsaved-mark-recovery.ts').catch(()=>null);

test('CONTROL E01 existing mark reader returns the exact present record without writes',()=>{
  const s=new Storage([[key,rawRecord(K,[a],[b])]]);
  const before=new Map(s.map),r=readUnsavedMarks(s,K);
  assert.equal(r.kind,'present');assert.equal(r.raw,before.get(key));
  assert.deepEqual(r.marks,[a]);assert.deepEqual(r.carry,[b]);
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
});
test('CONTROL E02 existing moving reader validates a journal entry without writes',()=>{
  const s=new Storage([[MARKS_MOVING_KEY,validMoving]]);
  const before=new Map(s.map),r=readMoving(s);
  assert.equal(r.kind,'present');assert.equal(r.entries.length,1);
  assert.equal(r.entries[0].txn,'t1');assert.equal(r.raw,validMoving);
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
});
test('CONTROL E03 quarantine is a durable read fact and remains byte-exact',()=>{
  const sample='{"entries":';
  const s=new Storage([[MARKS_MOVING_CORRUPT_KEY,sample]]);
  const before=new Map(s.map),r=readQuarantine(s);
  assert.deepEqual(r,{kind:'present',raw:sample});
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
});
test('CONTROL E04 identity uses the exact projectId/path pair',()=>{
  assert.equal(identityOf(a),JSON.stringify([null,'a.md']));
  assert.notEqual(identityOf(a),identityOf(mark('project-b','a.md')));
  assert.notEqual(identityOf(a),identityOf(mark(null,'b.md')));
});
test('CONTROL E05 unknown project membership is deferred, not silently dropped',()=>{
  const split=partitionMarks([b],'multi',{kind:'unknown',reason:'loading'});
  assert.deepEqual(split.eligible,[]);assert.deepEqual(split.drop,[]);
  assert.deepEqual(split.deferred,[b]);
});
test('CONTROL E06 unknown membership refuses an executable mark plan',()=>{
  const plan=planMarkSet({dirty:[],historical:[b],storedCarry:[],adoptedCarry:[],
    mode:'multi',alive:{kind:'unknown',reason:'incomplete'}});
  assert.equal(plan.refused,'alive-unknown');
  assert.equal(plan.retention.complete,false);
});
test('CONTROL E07 unavailable record reads remain unavailable, never absent',()=>{
  const s=new Storage();s.unavailable.add(key);
  const r=readUnsavedMarks(s,K);
  assert.equal(r.kind,'unavailable');assert.notEqual(r.kind,'absent');
  assert.deepEqual(s.ops,[]);
});
test('CONTROL E08 future journal versions remain invalid and are not rewritten',()=>{
  const raw=JSON.stringify({version:2,savedAt:at,entries:[]});
  const s=new Storage([[MARKS_MOVING_KEY,raw]]),before=new Map(s.map);
  const r=readMoving(s);
  assert.equal(r.kind,'invalid');assert.equal(r.reason,'version');
  assert.deepEqual(s.ops,[]);assert.deepEqual(s.map,before);
});

test('RED E01 verifyDelivery exports strict digest-then-transaction evidence',()=>{
  assert.equal(typeof recovery?.verifyDelivery,'function','target capability missing: verifyDelivery');
});
test('RED E02 resolveChain exports bounded, evidence-checked chain resolution',()=>{
  assert.equal(typeof recovery?.resolveChain,'function','target capability missing: resolveChain');
});
test('RED E03 planSeedSources exports read-only seed/source inspection without claims',()=>{
  assert.equal(typeof recovery?.planSeedSources,'function','target capability missing: planSeedSources');
});
test('RED E04 planMarksMigration exports read-only seven-source migration planning',()=>{
  assert.equal(typeof recovery?.planMarksMigration,'function','target capability missing: planMarksMigration');
});
