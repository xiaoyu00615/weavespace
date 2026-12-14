import assert from 'node:assert/strict';
import {test} from 'node:test';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {applyPage,emptyLevels} from '../../apps/shell/src/components/tree-model.ts';
import {projectResourceReference} from '../../packages/contracts/resource-view.ts';
import {planResourcePlacement} from '../../apps/shell/src/resource-views/resource-placement.ts';
import {paneResourcesOf} from '../../apps/shell/src/resource-views/workspace-resource-state.ts';
import {captureResourceLayout,decodeResourceLayout,readResourceLayout,saveResourceLayout,resourceLayoutKey} from '../../apps/shell/src/resource-views/resource-layout-record.ts';
import {planResourceLayoutRestore} from '../../apps/shell/src/resource-views/resource-layout-plan.ts';
import {captureLayoutPresetShape} from '../../apps/shell/src/state/layout-presets.ts';
import {workspace,admit} from '../fixtures/resource-pane-fixture.ts';
import type {WorkspaceState} from '../../apps/shell/src/state/types.ts';
const key='workspace-test-123456',owner=()=> 'viewer';
function fixture(anchor='tree:fresh'):WorkspaceState{
 const levels=applyPage(emptyLevels(),'',{entries:[{id:'a',name:'a.png',kind:'file',extension:'.png',relPath:'a.png'},{id:'b',name:'b.png',kind:'file',extension:'.png',relPath:'b.png'}],anchors:{'a.png':anchor,'b.png':anchor},cursor:null,nextCursor:null,total:2});
 return {...INITIAL_STATE,...workspace(),workspaceKey:key,treeByProject:{p:levels},docLifecycle:{d:1},docLifecycleSerial:1};
}
function saved(){
 let s=fixture('tree:old');
 for(const path of ['a.png','b.png']){
  const ref=projectResourceReference({workspaceKey:key,projectId:'p',path,anchor:'tree:old',extension:'.png',providerId:'viewer'})!;
  const plan=planResourcePlacement(s,'left',ref,'right',admit);assert.ok(plan.ok);s=workspaceReducer(s,plan.action);
 }
 const record=captureResourceLayout(s,admit);assert.ok(record);return {s,record};
}
test('IMG07B-01 strict metadata only record, no anchors, IDs, bytes, draft or credentials',()=>{
 const {s,record}=saved(),raw=JSON.stringify(record);
 assert.ok(!/tree:old|rv:|unsaved|hostViewId|providerId|bytes|token|blob:/.test(raw));
 assert.deepEqual(decodeResourceLayout(raw,key,'p'),record);
 assert.equal(record.views.length,2);assert.deepEqual(record.shape,captureLayoutPresetShape(s.layoutTree));
});
test('IMG07B-02 corrupt, cross-scope, traversal and extra fields rejected',()=>{
 const {record}=saved();
 for(const bad of [{...record,blob:'blob:x'},{...record,projectId:'other'},{...record,views:[{slot:0,path:'../a.png',selected:true}]},{...record,views:[{slot:0,path:'C:/a.png',selected:true}]},{...record,views:[{...record.views[0],anchor:'old'}]},{...record,views:[record.views[0],record.views[0]]}]){
  assert.equal(decodeResourceLayout(JSON.stringify(bad),key,'p'),null);
 }
});
test('IMG07B-03 re-resolve fresh tree identity and restore layout without changing text draft',()=>{
 const {s:old,record}=saved(),s=fixture(),plan=planResourceLayoutRestore(s,record,owner,admit);assert.ok(plan);
 assert.ok(plan.items.every(i=>i.reference.anchor==='tree:fresh'));
 const result=workspaceReducer(s,plan.action);
 assert.deepEqual(captureLayoutPresetShape(result.layoutTree),captureLayoutPresetShape(old.layoutTree));
 assert.deepEqual(result.tabs,s.tabs);assert.deepEqual(result.viewInstances,s.viewInstances);
 assert.equal(paneResourcesOf(result).views.length,2);assert.equal(workspaceReducer(result,plan.action),result);
});
test('IMG07B-04 missing anchor, denied owner and stale commit reject entire layout',()=>{
 const {record}=saved(),s=fixture();
 assert.equal(planResourceLayoutRestore({...s,treeByProject:{}},record,owner,admit),null);
 assert.equal(planResourceLayoutRestore(s,record,()=>null,admit),null);
 assert.equal(planResourceLayoutRestore(s,record,owner,r=>r.path!=='b.png'),null);
 const plan=planResourceLayoutRestore(s,record,owner,admit);assert.ok(plan);
 const stale=fixture('tree:changed');assert.equal(workspaceReducer(stale,plan.action),stale);
});
test('IMG07B-05 isolated explicit storage and failed write cannot touch original doc record',()=>{
 const {s,record}=saved(),map=new Map([['ws:workspace:v1:record:'+key,'document-record']]);
 const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);}};
 assert.equal(saveResourceLayout(storage,s,admit),true);assert.deepEqual(readResourceLayout(storage,s),record);
 assert.equal(map.get('ws:workspace:v1:record:'+key),'document-record');
 assert.equal(readResourceLayout(storage,{...s,workspaceKey:'different-workspace'}),null);
 assert.equal(saveResourceLayout(storage,s,()=>false),false);
 assert.equal(saveResourceLayout({...storage,setItem(){throw Error('quota');}},s,admit),false);
 assert.ok(resourceLayoutKey(s)?.startsWith('ws:resource-layout:v1:'));
});
