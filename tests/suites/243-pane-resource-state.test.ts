import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyPaneResources,openPaneResource,activatePaneResource,closePaneResource,clearPaneResources,reconcilePaneResources,selectPaneDocument} from '../../apps/shell/src/resource-views/pane-resource-state.ts';
import {admit,reference,workspace} from '../fixtures/resource-pane-fixture.ts';
test('IMG03A-01 same exact reference deduplicates in group; independent across groups',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'left',reference(),admit);assert.ok(a.ok);
 const again=openPaneResource(a.state,ws,'left',reference(),admit);assert.ok(again.ok);assert.equal(again.viewInstanceId,a.viewInstanceId);
 const b=openPaneResource(again.state,ws,'right',reference(),admit);assert.ok(b.ok);
 assert.notEqual(a.viewInstanceId,b.viewInstanceId);assert.equal(b.focusGroupId,'right');assert.equal(b.state.views.length,2);
 assert.equal(ws.tabs.length,1);assert.equal(ws.tabs[0].buffer,'unsaved');assert.equal(ws.focusedGroupId,'left');
});
test('IMG03A-02 different anchor is distinct, per-group active selection and close fallback',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'left',reference(),admit);assert.ok(a.ok);
 const b=openPaneResource(a.state,ws,'left',reference('a.png','tree:2'),admit);assert.ok(b.ok);
 const c=openPaneResource(b.state,ws,'right',reference(),admit);assert.ok(c.ok);
 const active=activatePaneResource(c.state,ws,a.viewInstanceId,admit);assert.ok(active.ok);
 const next=closePaneResource(active.state,a.viewInstanceId);
 assert.deepEqual(next.selected.map(s=>s.viewInstanceId).sort(),[b.viewInstanceId,c.viewInstanceId].sort());
 assert.deepEqual(closePaneResource(next,b.viewInstanceId).selected,[{groupId:'right',viewInstanceId:c.viewInstanceId}]);
});
test('IMG03A-03 explicit document selection changes only its group; wrong identity rejected',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'left',reference(),admit);assert.ok(a.ok);
 assert.equal(selectPaneDocument(a.state,ws,'right','vi:d'),a.state);
 assert.equal(selectPaneDocument(a.state,ws,'left',a.viewInstanceId),a.state);
 const next=selectPaneDocument(a.state,ws,'left','vi:d');assert.equal(next.views.length,1);assert.equal(next.selected.length,0);
 assert.equal(ws.tabs[0].dirty,true);
});
test('IMG03A-04 denied scopes, missing group and permission failures never create views',()=>{
 const ws=workspace(),s=emptyPaneResources();
 for(const context of [{...ws,mode:'demo' as const},{...ws,activeProjectId:'other'},{...ws,workspaceKey:'other'},{...ws,projects:[]}]){
  assert.equal(openPaneResource(s,context,'left',reference(),admit).ok,false);
 }
 assert.equal(openPaneResource(s,ws,'missing',reference(),admit).ok,false);
 assert.equal(openPaneResource(s,ws,'left',reference(),()=>false).ok,false);
 assert.equal(openPaneResource(s,ws,'left',reference(),()=>{throw Error('denied')}).ok,false);
});
test('IMG03A-05 collapse, revoke and scope clear do not resurrect resource identities',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'left',reference(),admit);assert.ok(a.ok);
 const b=openPaneResource(a.state,ws,'right',reference(),admit);assert.ok(b.ok);
 const narrow={...ws,layoutTree:{...ws.layoutTree,root:{type:'pane' as const,nodeId:'pane:1',groupId:'left'}}};
 const n=reconcilePaneResources(b.state,narrow,admit);assert.equal(n.views.length,1);
 assert.equal(reconcilePaneResources(n,ws,admit).views.length,1);
 const revoked=reconcilePaneResources(n,ws,()=>false);assert.equal(revoked.views.length,0);
 const reopened=openPaneResource(clearPaneResources(revoked),ws,'left',reference(),admit);assert.ok(reopened.ok);
 assert.notEqual(reopened.viewInstanceId,a.viewInstanceId);assert.notEqual(reopened.viewInstanceId,b.viewInstanceId);
 assert.equal(activatePaneResource(reopened.state,ws,a.viewInstanceId,admit).ok,false);
});
test('IMG03A-06 view cap and collision with existing text identity fail closed',()=>{
 const ws=workspace(),conflict={...ws,viewInstances:{...ws.viewInstances,'rv:1':{viewInstanceId:'rv:1',groupId:null,docId:'d',hostViewId:null}}};
 let s=emptyPaneResources();
 for(let i=0;i<16;i++){const a=openPaneResource(s,conflict,'left',reference(i+'.png'),admit);assert.ok(a.ok);assert.notEqual(a.viewInstanceId,'rv:1');s=a.state;}
 const refused=openPaneResource(s,conflict,'right',reference('extra.png'),admit);assert.equal(refused.ok,false);assert.equal(refused.state.views.length,16);
});
