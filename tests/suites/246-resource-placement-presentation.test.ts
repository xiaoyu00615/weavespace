import assert from 'node:assert/strict';
import {test} from 'node:test';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {applyPage,emptyLevels} from '../../apps/shell/src/components/tree-model.ts';
import {planResourcePlacement} from '../../apps/shell/src/resource-views/resource-placement.ts';
import {paneResourcesOf} from '../../apps/shell/src/resource-views/workspace-resource-state.ts';
import {captureEditSource,admitsEditSource} from '../../apps/shell/src/state/edit-source.ts';
import {nodeContainsGroup,paneIsPresented} from '../../apps/shell/src/state/pane-presentation.ts';
import {listPanes} from '../../apps/shell/src/state/layout-tree.ts';
import {admit,reference,workspace} from '../fixtures/resource-pane-fixture.ts';
import type {WorkspaceState} from '../../apps/shell/src/state/types.ts';
function fixture():WorkspaceState{
 const levels=applyPage(emptyLevels(),'',{entries:[{id:'doc:a',name:'a.png',kind:'file',extension:'.png',relPath:'a.png'}],anchors:{'a.png':'tree:1'},cursor:null,nextCursor:null,total:1});
 return {...INITIAL_STATE,...workspace(),treeByProject:{p:levels},docLifecycle:{d:1},docLifecycleSerial:1};
}
function open(s:WorkspaceState,placement:'current-pane'|'right'|'below',group='left'){
 const p=planResourcePlacement(s,group,reference(),placement,admit);assert.ok(p.ok);return workspaceReducer(s,p.action);
}
test('IMG04-01 right or below opens one empty resource pane atomically without document clone',()=>{
 for(const placement of ['right','below'] as const){
  const s=fixture(),n=open(s,placement);
  assert.equal(listPanes(n.layoutTree).length,3);assert.equal(n.focusedGroupId,paneResourcesOf(n).views[0].groupId);
  assert.equal(n.viewGroups[n.focusedGroupId].viewInstanceIds.length,0);
  assert.deepEqual(n.viewInstances,s.viewInstances);assert.deepEqual(n.tabs,s.tabs);
  const branch=n.layoutTree.root;assert.equal(branch.type,'split');if(branch.type==='split'){assert.equal(branch.children[0].type,'split');if(branch.children[0].type==='split')assert.equal(branch.children[0].orientation,placement==='right'?'horizontal':'vertical');}
 }
});
test('IMG04-02 refused permission or stale anchor leaves layout untouched',()=>{
 const s=fixture();assert.deepEqual(planResourcePlacement(s,'left',reference(),'right',()=>false),{ok:false});
 const p=planResourcePlacement(s,'left',reference(),'right',admit);assert.ok(p.ok);
 const changed={...s,treeByProject:{}};assert.equal(workspaceReducer(changed,p.action),changed);
 const once=workspaceReducer(s,p.action);assert.equal(workspaceReducer(once,p.action),once);
});
test('IMG04-03 maximize is presentation only and preserves resources, tree, dirty and bindings',()=>{
 const s=open(fixture(),'current-pane','right'),tree=s.layoutTree,views=paneResourcesOf(s);
 const max=workspaceReducer(s,{type:'TOGGLE_PANE_MAXIMIZED',groupId:'right'});
 assert.equal(max.maximizedGroupId,'right');assert.equal(max.layoutTree,tree);
 assert.deepEqual(paneResourcesOf(max),views);assert.deepEqual(max.tabs,s.tabs);assert.deepEqual(max.viewInstances,s.viewInstances);
 assert.equal(paneIsPresented(max,'left'),false);assert.equal(paneIsPresented(max,'right'),true);
 assert.equal(nodeContainsGroup(tree.root,'right'),true);assert.equal(nodeContainsGroup(tree.root,'absent'),false);
 const restore=workspaceReducer(max,{type:'TOGGLE_PANE_MAXIMIZED',groupId:'right'});
 assert.equal(restore.maximizedGroupId,null);assert.equal(restore.layoutTree,tree);assert.deepEqual(paneResourcesOf(restore),views);
});
test('IMG04-04 hidden text edit denied; explicit focus and scope transitions restore layout',()=>{
 const s=open(fixture(),'current-pane','right'),source=captureEditSource(s,'d','vi:d');assert.ok(source);
 const max=workspaceReducer(s,{type:'TOGGLE_PANE_MAXIMIZED',groupId:'right'});
 assert.equal(admitsEditSource(max,'d',source,'edit'),false);
 const focused=workspaceReducer(max,{type:'FOCUS_GROUP',groupId:'left'});assert.equal(focused.maximizedGroupId,null);assert.equal(admitsEditSource(focused,'d',source,'edit'),true);
 const away=workspaceReducer(max,{type:'SET_NAV_KEY',key:'plugins'});assert.equal(away.maximizedGroupId,null);
 const split=open(max,'below','right');assert.equal(split.maximizedGroupId,null);assert.equal(listPanes(split.layoutTree).length,3);
});
test('IMG04-05 rejected target and last pane never enter maximize',()=>{
 const s=fixture();const invalid=workspaceReducer(s,{type:'TOGGLE_PANE_MAXIMIZED',groupId:'missing'});assert.equal(invalid.maximizedGroupId??null,null);
 const single=workspaceReducer(s,{type:'COLLAPSE_GROUP',groupId:'right'});
 assert.equal(workspaceReducer(single,{type:'TOGGLE_PANE_MAXIMIZED',groupId:'left'}).maximizedGroupId??null,null);
});
