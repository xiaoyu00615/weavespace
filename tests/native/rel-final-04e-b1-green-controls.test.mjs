import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyDelivery,resolveMigrationChain,planMarksMigration} from '../../apps/shell/src/state/unsaved-mark-migration-plan.ts';
import {digestOf,unsavedMarkKey,MARKS_MOVING_KEY as journal,MARKS_MOVING_CORRUPT_KEY as q,MARKS_LAST_KEY as pointer} from '../../apps/shell/src/state/unsaved-marks.ts';
const A='a'.repeat(64),B='b'.repeat(64),C='c'.repeat(64),at='2026-12-02T00:00:00.000Z';
const m=(path,projectId=null)=>({path,projectId}),a=m('a.md'),b=m('b.md');
const raw=(k,marks,txn=null)=>JSON.stringify({version:1,workspaceKey:k,savedAt:at,marks,carry:[],degraded:false,commit:{txn,digest:digestOf(marks,[],false)}});
const edge=(over={})=>({txn:'t1',kind:'move',from:A,to:B,ts:at,digest:digestOf([a,b],[],false),attempts:0,phase:'planned',degraded:false,...over});
const jr=entries=>JSON.stringify({version:1,savedAt:at,entries});
function fixture(){
 const map=new Map([[unsavedMarkKey(A),raw(A,[a])],[unsavedMarkKey(B),raw(B,[b])]]);
 const writes=[],reads=[];
 const storage={getItem(k){reads.push(k);return map.get(k)??null;},setItem(k,v){writes.push(k);map.set(k,v);},removeItem(k){writes.push(k);map.delete(k);}};
 const empty=()=>({workspaceKey:null,tabs:[]});
 const port={unsavedHints:()=>[],unclaimedBatch:empty,pendingBatch:empty,adoptedCarryBatch:empty};
 const args={storage,from:A,to:B,entryTxn:null,state:{mode:'live',workspaceKey:B,workspaceMode:'legacy',tabs:[]},port,alive:{kind:'trusted',ids:new Set(['p'])}};
 return {map,writes,reads,storage,args,port};
}
const noWrites=f=>assert.deepEqual(f.writes,[]);
test('G01 unlogged caller evidence is not a plan authorization; wrong direction and terminal entry refuse',()=>{
 const f=fixture();f.map.set(unsavedMarkKey(B),raw(B,[a,b],'t1'));
 assert.equal(verifyDelivery(f.storage,edge()),true);
 assert.equal(planMarksMigration({...f.args,entryTxn:'t1'}).ok,false);
 for(const e of [edge({from:C}),edge({phase:'done'}),edge({phase:'superseded'})]){
  f.map.set(journal,jr([e]));assert.equal(planMarksMigration({...f.args,entryTxn:'t1'}).ok,false);
 }
 noWrites(f);
});
test('G02 other active transaction or owned source blocks planning',()=>{
 const f=fixture();f.map.set(journal,jr([edge({from:C})]));
 assert.equal(planMarksMigration(f.args).ok,false);
 f.map.delete(journal);f.map.set(unsavedMarkKey(A),raw(A,[a],'owned'));
 assert.equal(planMarksMigration(f.args).ok,false);noWrites(f);
});
test('G03 source change during port read cannot return stale successful plan',()=>{
 const f=fixture();const fresh=raw(A,[a,m('new.md')]);
 const port={...f.port,pendingBatch(){f.map.set(unsavedMarkKey(A),fresh);return {workspaceKey:null,tabs:[]};}};
 assert.deepEqual(planMarksMigration({...f.args,port}),{ok:false,reason:'source-unreadable'});
 assert.equal(f.map.get(unsavedMarkKey(A)),fresh);noWrites(f);
});
test('G04 future/corrupt pointer and invalid source are not silently treated as empty',()=>{
 for(const k of [pointer,unsavedMarkKey(A),unsavedMarkKey(B)]){
  const f=fixture();f.map.set(k,'{broken');assert.equal(planMarksMigration(f.args).ok,false);noWrites(f);
 }
});
test('G05 trusted project removal does not authorize a B1 policy drop',()=>{
 const f=fixture();f.map.set(unsavedMarkKey(A),raw(A,[m('gone.md','gone')]));
 assert.deepEqual(planMarksMigration(f.args),{ok:false,reason:'policy-drop'});noWrites(f);
});
test('G06 invalid direction and superseded edges do not produce chain evidence',()=>{
 const f=fixture();f.map.set(journal,jr([edge({phase:'superseded'})]));
 assert.deepEqual(resolveMigrationChain(f.storage,A),{ok:false,reason:'no-edge'});
 assert.deepEqual(resolveMigrationChain(f.storage,'bad'),{ok:false,reason:'invalid-key'});
 assert.equal(verifyDelivery(f.storage,edge({from:B})),false);noWrites(f);
});
test('G07 absent source is not a destructive instruction; identical path distinct project preserved',()=>{
 const f=fixture();f.map.delete(unsavedMarkKey(A));f.map.set(unsavedMarkKey(B),raw(B,[m('same.md'),m('same.md','p')]));
 const r=planMarksMigration(f.args);assert.equal(r.ok,true);assert.equal(r.plan.sourceCount,2);
 assert.equal(r.plan.marks.length+r.plan.carry.length,2);noWrites(f);
});
