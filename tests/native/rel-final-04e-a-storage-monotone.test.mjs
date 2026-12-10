import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MARKS_MOVING_KEY as journal, MARKS_MOVING_CORRUPT_KEY as sample,
  MARKS_LAST_KEY as pointer, unsavedMarkKey, digestOf, writeMarksRecord,
  writeMarksForAutosave, readUnsavedMarks, repairJournal} from '../../apps/shell/src/state/unsaved-marks.ts';
const K='a'.repeat(64), key=unsavedMarkKey(K), at='2026-12-02T00:00:00.000Z';
const old={projectId:null,path:'old.md'}, fresh={projectId:null,path:'new.md'}, third={projectId:null,path:'third.md'};
const policy={txn:null,quarantinePolicy:'monotone-record-only'};
const raw=(marks)=>JSON.stringify({version:1,workspaceKey:K,savedAt:at,marks,carry:[],degraded:false,commit:{txn:null,digest:digestOf(marks,[],false)}});
const p=(marks=[old,fresh])=>({marks,carry:[],degraded:false});
function fixture(){
 const map=new Map([[key,raw([old])],[journal,'{broken'],[pointer,'opaque pointer bytes']]);
 const ops=[],reads=new Map();let beforeRead=()=>{},afterSet=()=>{};
 const storage={getItem(k){const n=(reads.get(k)??0)+1;reads.set(k,n);beforeRead(k,n);return map.get(k)??null;},
 setItem(k,v){ops.push(['set',k]);map.set(k,v);afterSet(k);},removeItem(k){ops.push(['remove',k]);map.delete(k);}};
 assert.deepEqual(repairJournal(storage,'{broken'),{ok:true,quarantined:true});ops.length=0;reads.clear();
 return {map,ops,storage,onRead(fn){beforeRead=fn;},onSet(fn){afterSet=fn;}};
}
test('A01 eligible write never grants autosave pointer access; unknown or healthy opt-in refused',()=>{
 const f=fixture(),before=new Map(f.map);
 const a=writeMarksForAutosave(f.storage,K,p(),undefined,policy);
 assert.equal(a.record.ok,false);assert.equal(a.pointer,'untouched');assert.equal(a.pointerWrites,0);
 assert.equal(writeMarksRecord(f.storage,K,p(),{...policy,quarantinePolicy:'unknown'}).ok,false);
 assert.deepEqual(f.ops,[]);assert.deepEqual(f.map,before);
 f.map.delete(sample);const healthy=new Map(f.map);
 assert.equal(writeMarksRecord(f.storage,K,p(),policy).ok,false);
 assert.deepEqual(f.ops,[]);assert.deepEqual(f.map,healthy);
});
test('A02 valid nonempty journal or nonrepairable sample blocks opt-in',()=>{
 for(const variant of ['active','future','valid']){
  const f=fixture();
  if(variant==='active')f.map.set(journal,JSON.stringify({version:1,savedAt:at,entries:[{txn:'t1',kind:'move',from:K,to:'b'.repeat(64),ts:at,digest:null,attempts:0,phase:'planned',degraded:false}]}));
  if(variant==='future')f.map.set(sample,JSON.stringify({version:2,savedAt:at,entries:[]}));
  if(variant==='valid')f.map.set(sample,JSON.stringify({version:1,savedAt:at,entries:[]}));
  const before=new Map(f.map);assert.equal(writeMarksRecord(f.storage,K,p(),policy).ok,false);
  assert.deepEqual(f.ops,[]);assert.deepEqual(f.map,before);
 }
});
test('A03 observable precommit record/sample/journal change refuses without overwrite',()=>{
 for(const k of [key,sample,journal]){
  const f=fixture(),replacement=k===key?raw([old,third]):'external change';
  f.onRead((read,n)=>{if(read===k&&n===2)f.map.set(k,replacement);});
  const r=writeMarksRecord(f.storage,K,p(),policy);
  assert.equal(r.ok,false);assert.equal(r.wroteRecord,false);
  assert.deepEqual(f.ops,[]);assert.equal(f.map.get(k),replacement);
 }
});
test('A04 postcommit isolation evidence change is unconfirmed; never rollback or touch pointer',()=>{
 const f=fixture();f.onSet(k=>{if(k===key)f.map.set(sample,'external sample change');});
 const r=writeMarksRecord(f.storage,K,p(),policy);
 assert.equal(r.ok,false);assert.equal(r.reason,'verify-failed');assert.equal(r.wroteRecord,true);
 assert.deepEqual(f.ops,[['set',key]]);assert.deepEqual(readUnsavedMarks(f.storage,K).marks,[old,fresh]);
 assert.equal(f.map.get(sample),'external sample change');assert.equal(f.map.get(pointer),'opaque pointer bytes');
});
test('A05 byte-identical repeat performs no write and stays quarantined',()=>{
 const f=fixture();assert.equal(writeMarksRecord(f.storage,K,p(),policy).ok,true);
 const before=new Map(f.map);f.ops.length=0;
 const r=writeMarksRecord(f.storage,K,p(),policy);
 assert.equal(r.ok,true);assert.equal(r.wroteRecord,false);assert.deepEqual(f.ops,[]);assert.deepEqual(f.map,before);
});
test('A06 specific monotone refusal cannot be mistaken for quota or healthy state',()=>{
 const f=fixture(),before=new Map(f.map);const r=writeMarksRecord(f.storage,K,p([fresh]),policy);
 assert.equal(r.ok,false);assert.equal(r.reason,'guarded-monotone');assert.deepEqual(f.ops,[]);assert.deepEqual(f.map,before);
});
