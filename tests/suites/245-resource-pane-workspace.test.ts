import assert from 'node:assert/strict';
import {test} from 'node:test';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {applyPage,emptyLevels} from '../../apps/shell/src/components/tree-model.ts';
import {openPaneResource} from '../../apps/shell/src/resource-views/pane-resource-state.ts';
import {hasSelectedPaneResource,paneResourcesOf} from '../../apps/shell/src/resource-views/workspace-resource-state.ts';
import {captureEditSource,admitsEditSource} from '../../apps/shell/src/state/edit-source.ts';
import {focusedDocumentTools} from '../../apps/shell/src/document-tools/focused-document-tools.ts';
import {admit,reference,workspace} from '../fixtures/resource-pane-fixture.ts';
import type {WorkspaceState} from '../../apps/shell/src/state/types.ts';
function levels(anchor='tree:1'){return applyPage(emptyLevels(),'',{entries:[{id:'doc:a',name:'a.png',kind:'file',extension:'.png',relPath:'a.png'}],anchors:{'a.png':anchor},cursor:null,nextCursor:null,total:1});}
function fixture():WorkspaceState{return {...INITIAL_STATE,...workspace(),treeByProject:{p:levels()},docLifecycle:{d:1},docLifecycleSerial:1};}
function opened(s:WorkspaceState,group='left'){
 const plan=openPaneResource(paneResourcesOf(s),s,group,reference(),admit);assert.ok(plan.ok);
 return workspaceReducer(s,{type:'RESOURCE_PANE_COMMIT',resources:plan.state,focusGroupId:plan.focusGroupId});
}
test('IMG03B-01 synchronous resource selection blocks old edit/save source and tools without altering document',()=>{
 const s=fixture(),source=captureEditSource(s,'d','vi:d');assert.ok(source);
 assert.equal(admitsEditSource(s,'d',source,'edit'),true);assert.equal(admitsEditSource(s,'d',source,'save'),true);
 const n=opened(s);assert.equal(hasSelectedPaneResource(n),true);assert.equal(n.tabs[0].buffer,'unsaved');assert.equal(n.tabs[0].dirty,true);
 assert.equal(admitsEditSource(n,'d',source,'edit'),false);assert.equal(admitsEditSource(n,'d',source,'save'),false);
 assert.equal(focusedDocumentTools(n,false,()=>true),null);
 const restored=workspaceReducer(n,{type:'RESOURCE_PANE_TEXT',groupId:'left'});
 assert.equal(hasSelectedPaneResource(restored),false);assert.equal(paneResourcesOf(restored).views.length,1);
 assert.equal(admitsEditSource(restored,'d',source,'save'),true);
});
test('IMG03B-02 resource focus does not disable sibling text edit; save requires actual focus',()=>{
 const s=fixture(),source=captureEditSource(s,'d','vi:d');assert.ok(source);
 const n=opened(s,'right');assert.equal(n.focusedGroupId,'right');assert.equal(hasSelectedPaneResource(n),true);
 assert.equal(admitsEditSource(n,'d',source,'save'),false);assert.equal(admitsEditSource(n,'d',source,'edit'),true);
});
test('IMG03B-03 reducer prunes anchor change, navigation and ABA without resetting serial',()=>{
 const s=opened(fixture());const id=paneResourcesOf(s).views[0].viewInstanceId;
 const changed={...s,treeByProject:{p:levels('tree:2')}};
 const pruned=workspaceReducer(changed,{type:'NOTICE',message:'tree changed'});
 assert.equal(paneResourcesOf(pruned).views.length,0);
 const away=workspaceReducer(s,{type:'SET_NAV_KEY',key:'plugins'});
 const back=workspaceReducer(away,{type:'SET_NAV_KEY',key:'projects'});
 assert.equal(paneResourcesOf(back).views.length,0);const fresh=opened(back);
 assert.notEqual(paneResourcesOf(fresh).views[0].viewInstanceId,id);
});
test('IMG03B-04 split on active resource does not clone underlying document into new group',()=>{
 const s=opened(fixture());
 const n=workspaceReducer(s,{type:'SPLIT_GROUP',groupId:'left',orientation:'horizontal',position:'second',newGroupId:'extra',newPaneNodeId:'pane:extra',newSplitNodeId:'split:extra'});
 assert.ok(n.viewGroups.extra);assert.equal(n.viewGroups.extra.viewInstanceIds.length,0);
 assert.equal(n.tabs.length,1);assert.equal(n.tabs[0].dirty,true);
});
