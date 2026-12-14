import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyPaneResources,openPaneResource,selectPaneDocument,closePaneResource} from '../../apps/shell/src/resource-views/pane-resource-state.ts';
import {activePaneSubject,focusedDocumentSubject,mixedPaneTabs} from '../../apps/shell/src/resource-views/pane-subject.ts';
import {admit,reference,workspace} from '../fixtures/resource-pane-fixture.ts';
test('IMG03A-07 mixed tab projection preserves document dirty state and exactly one active subject',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'left',reference('art/a.png'),admit);assert.ok(a.ok);
 const rows=mixedPaneTabs(a.state,ws,'left',admit);assert.equal(rows.length,2);
 assert.deepEqual(rows.map(r=>[r.kind,r.active]),[['document',false],['readonly-resource',true]]);
 assert.equal(rows[0].kind==='document'&&rows[0].dirty,true);
 assert.equal(rows[1].kind==='readonly-resource'&&rows[1].title,'a.png');assert.equal('docId' in rows[1],false);
 assert.equal(focusedDocumentSubject(a.state,ws,admit),null);
 const restored=selectPaneDocument(a.state,ws,'left','vi:d');assert.equal(focusedDocumentSubject(restored,ws,admit)?.docId,'d');
 assert.equal(restored.views.length,1);assert.equal(ws.tabs[0].buffer,'unsaved');
});
test('IMG03A-08 text and resource panes use only existing workspace focus',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'right',reference(),admit);assert.ok(a.ok);
 assert.equal(activePaneSubject(a.state,ws,'right',admit)?.kind,'readonly-resource');
 assert.equal(focusedDocumentSubject(a.state,ws,admit)?.docId,'d');
 assert.equal(focusedDocumentSubject(a.state,{...ws,focusedGroupId:'right'},admit),null);
 assert.equal(focusedDocumentSubject(a.state,{...ws,focusedGroupId:'missing'},admit),null);
});
test('IMG03A-09 stale resource selection never silently targets underlying text',()=>{
 const ws=workspace(),a=openPaneResource(emptyPaneResources(),ws,'left',reference(),admit);assert.ok(a.ok);
 assert.equal(focusedDocumentSubject(a.state,ws,()=>false),null);
 assert.equal(focusedDocumentSubject(a.state,{...ws,activeProjectId:'other'},admit),null);
 assert.equal(mixedPaneTabs(a.state,ws,'left',()=>false).some(r=>r.active),false);
 assert.equal(focusedDocumentSubject(a.state,{...ws,navKey:'plugins'},admit),null);
 assert.equal(focusedDocumentSubject(closePaneResource(a.state,a.viewInstanceId),ws,admit)?.docId,'d');
});
test('IMG03A-10 malformed document membership or stale group cannot become active',()=>{
 const ws=workspace(),s=emptyPaneResources();
 assert.equal(focusedDocumentSubject(s,{...ws,tabs:[]},admit),null);
 assert.equal(focusedDocumentSubject(s,{...ws,viewInstances:{'vi:d':{...ws.viewInstances['vi:d'],groupId:'right'}}},admit),null);
 assert.equal(mixedPaneTabs(s,{...ws,viewInstances:{'vi:d':{...ws.viewInstances['vi:d'],groupId:'right'}}},'left',admit).length,0);
});
