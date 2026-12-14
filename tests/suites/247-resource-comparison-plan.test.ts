import assert from 'node:assert/strict';
import {test} from 'node:test';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {applyPage,emptyLevels} from '../../apps/shell/src/components/tree-model.ts';
import {planResourceComparison} from '../../apps/shell/src/resource-views/compare-plan.ts';
import {paneResourcesOf} from '../../apps/shell/src/resource-views/workspace-resource-state.ts';
import {comparisonCandidates} from '../../apps/shell/src/resource-views/compare-candidates.ts';
import {listPanes} from '../../apps/shell/src/state/layout-tree.ts';
import {admit,reference,workspace} from '../fixtures/resource-pane-fixture.ts';
import type {WorkspaceState} from '../../apps/shell/src/state/types.ts';
const refs=['a.png','b.png','c.png','d.png'].map(p=>reference(p));
function fixture():WorkspaceState{
 const entries=refs.map(r=>({id:r.path,name:r.path,kind:'file' as const,extension:'.png',relPath:r.path}));
 const levels=applyPage(emptyLevels(),'',{entries,anchors:Object.fromEntries(refs.map(r=>[r.path,r.anchor])),cursor:null,nextCursor:null,total:4});
 return {...INITIAL_STATE,...workspace(),treeByProject:{p:levels},docLifecycle:{d:1},docLifecycleSerial:1};
}
test('IMG05-01 two, three and four image region preserves old groups and document bindings',()=>{
 for(const n of [2,3,4]){
  const s=fixture(),plan=planResourceComparison(s,refs.slice(0,n),admit);assert.ok(plan);
  const next=workspaceReducer(s,plan.action);
  assert.equal(listPanes(next.layoutTree).length,2+n);assert.equal(paneResourcesOf(next).views.length,n);
  assert.deepEqual(next.tabs,s.tabs);assert.deepEqual(next.viewInstances,s.viewInstances);
  for(const v of paneResourcesOf(next).views)assert.equal(next.viewGroups[v.groupId].viewInstanceIds.length,0);
  const steps=plan.action.steps;
  assert.equal(steps[0].split?.groupId,'left');assert.equal(steps[1].split?.groupId,steps[0].split?.newGroupId);
  if(n===3)assert.equal(steps[2].split?.groupId,steps[1].split?.newGroupId);
  if(n===4){assert.equal(steps[2].split?.groupId,steps[0].split?.newGroupId);assert.equal(steps[3].split?.groupId,steps[1].split?.newGroupId);}
  if(n>2)assert.equal(steps[2].split?.orientation,'vertical');
 }
});
test('IMG05-02 stale final anchor rejects complete batch without publishing earlier splits',()=>{
 const s=fixture(),plan=planResourceComparison(s,refs,admit);assert.ok(plan);
 const stale={...s,treeByProject:{p:applyPage(emptyLevels(),'',{entries:refs.slice(0,3).map(r=>({id:r.path,name:r.path,kind:'file',extension:'.png',relPath:r.path})),anchors:Object.fromEntries(refs.slice(0,3).map(r=>[r.path,r.anchor])),cursor:null,nextCursor:null,total:3})}};
 assert.equal(workspaceReducer(stale,plan.action),stale);
 const once=workspaceReducer(s,plan.action);assert.equal(workspaceReducer(once,plan.action),once);
});
test('IMG05-03 selection cap, duplicate, denied item and layout cap reject without mutation',()=>{
 const s=fixture();
 for(const selection of [refs.slice(0,1),[refs[0],refs[0]],[...refs,reference('extra.png')]])assert.equal(planResourceComparison(s,selection,admit),null);
 assert.equal(planResourceComparison(s,refs,r=>r.path!=='c.png'),null);
 // Fill the existing tree breadth-first, so depth cannot hide the pane-cap negative control.
 let large=s;
 const shallow=(node:WorkspaceState['layoutTree']['root'],depth=0):{id:string;depth:number}=>{if(node.type==='pane')return {id:node.groupId,depth};const a=shallow(node.children[0],depth+1),b=shallow(node.children[1],depth+1);return a.depth<=b.depth?a:b;};
 for(let i=0;i<14;i++){
  const g=shallow(large.layoutTree.root).id;
  large=workspaceReducer(large,{type:'SPLIT_GROUP',empty:true,groupId:g,orientation:'horizontal',position:'second',newGroupId:'cap:'+i,newPaneNodeId:'cap-pane:'+i,newSplitNodeId:'cap-split:'+i});
 }
 assert.equal(listPanes(large.layoutTree).length,16);
 assert.equal(planResourceComparison(large,refs.slice(0,2),admit),null);
 assert.deepEqual(s.tabs,fixture().tabs);
});
test('IMG05-04 picker only lists admitted current project loaded entries and exact anchors',()=>{
 const s=fixture(),c=comparisonCandidates(s,()=> 'viewer',r=>r.path!=='b.png');
 assert.deepEqual(c.map(r=>r.path),['a.png','c.png','d.png']);
 assert.equal(comparisonCandidates({...s,activeProjectId:'other'},()=> 'viewer',admit).length,0);
 assert.equal(comparisonCandidates(s,()=>null,admit).length,0);
 const l=s.treeByProject.p[''];assert.equal(comparisonCandidates({...s,treeByProject:{p:{'':{...l,status:'loading'}}}},()=> 'viewer',admit).length,0);
});
