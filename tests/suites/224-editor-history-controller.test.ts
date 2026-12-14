import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createEditorHistoryController,MAX_HISTORY_DOCUMENTS} from '../../apps/shell/src/document-tools/editor-history-controller.ts';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {createSyncStore} from '../../apps/shell/src/state/sync-store.ts';
import {planSplitLayout} from '../../apps/shell/src/state/layout-operations.ts';
import {admitsEditSource,type EditSource} from '../../apps/shell/src/state/edit-source.ts';
import type {DocTab} from '../../apps/shell/src/state/types.ts';
const selection=(start:number,end=start)=>({start,end,direction:'none' as const});
const snap=(text:string,at=text.length)=>({text,selection:selection(at)});
const tab=(id:string,buffer='a'):DocTab=>({docId:id,projectId:null,path:id+'.md',title:id,extension:'.md',mode:'demo',sessionId:null,viewId:null,buffer,dirty:false,documentState:'DEMO',baseVersion:null,revision:0,saving:false,lastStatus:null,errorCode:null});
function setup(){
 const store=createSyncStore(workspaceReducer,INITIAL_STATE),left=store.getState().focusedGroupId;
 const open=(id:string,view:string,group=left,buffer='a')=>{store.dispatch({type:'OPEN_VIEW_INSTANCE',tab:tab(id,buffer),groupId:group,viewInstanceId:view,hostViewId:null});store.dispatch({type:'SET_GROUP_MODE',groupId:group,mode:'editor'});store.dispatch({type:'FOCUS_GROUP',groupId:group});};
 open('a','vi:a');
 const calls:{id:string;text:string;source:EditSource}[]=[];let decline=false,writable=true,extra:(()=>void)|null=null;
 const h=createEditorHistoryController({getState:store.getState,subscribe:store.subscribe,writable:()=>writable,editDoc(id,text,source){assert.ok(admitsEditSource(store.getState(),id,source,'edit'));calls.push({id,text,source});if(!decline)store.dispatch({type:'EDIT_DOC',docId:id,text});extra?.();}});
 const buffer=(id='a')=>store.getState().tabs.find(t=>t.docId===id)?.buffer;
 function commit(id:string,view:string,text:string){const t=h.capture(id,view,selection(buffer(id)!.length));assert.ok(t);return h.commit(t,snap(text));}
 return {store,h,left,open,calls,buffer,commit,decline:(v:boolean)=>{decline=v;},writable:(v:boolean)=>{writable=v;},extra:(v:()=>void)=>{extra=v;}};
}
test('DOC02C2-01 one ledger for native and trusted tool edits; confirmed undo/redo selections',()=>{
 const s=setup();try{
 assert.equal(s.commit('a','vi:a','abc').status,'applied');
 const ticket=s.h.capture('a','vi:a',selection(0,3));assert.ok(ticket);
 assert.equal(s.h.run(ticket,source=>{assert.ok(admitsEditSource(s.store.getState(),'a',source,'edit'));s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'**abc**'});return {text:'**abc**',selection:selection(2,5)};}).status,'applied');
 assert.equal(s.h.run(ticket,()=>{throw Error('reused');}).status,'stale');
 assert.deepEqual(s.h.move('a','vi:a','undo'),{status:'applied',selection:selection(0,3)});assert.equal(s.buffer(),'abc');
 assert.deepEqual(s.h.move('a','vi:a','undo'),{status:'applied',selection:selection(1)});assert.equal(s.buffer(),'a');
 assert.equal(s.h.move('a','vi:a','redo').status,'applied');assert.equal(s.h.move('a','vi:a','redo').status,'applied');assert.equal(s.buffer(),'**abc**');
 assert.equal(s.calls.length,5);
 }finally{s.h.dispose();}
});
test('DOC02C2-02 same document across views shares history; different document isolated',()=>{
 const s=setup();try{
 s.commit('a','vi:a','ab');const plan=planSplitLayout(s.store.getState(),{groupId:s.left,orientation:'horizontal'});assert.ok(plan.ok);s.store.dispatch(plan.action);
 // SPLIT_GROUP already registers the sibling of the active document. Use its
 // actual allocated identity, not a requested ID that OPEN_VIEW_INSTANCE ignores.
 const right=plan.action.newGroupId;
 const state=s.store.getState(),sibling=state.viewGroups[right].activeViewInstanceId;
 assert.ok(sibling);assert.notEqual(sibling,'vi:a');assert.equal(state.viewInstances[sibling].docId,'a');
 assert.equal(state.tabs.filter(t=>t.docId==='a').length,1);
 assert.equal(state.tabs.find(t=>t.docId==='a')?.dirty,true);assert.equal(s.buffer(),'ab');
 s.store.dispatch({type:'FOCUS_GROUP',groupId:right});
 assert.equal(s.store.getState().focusedGroupId,right);
 assert.equal(s.h.capture('a','vi:a',selection(0)),null);
 // Negative control: neither the old inactive source nor a fabricated identity
 // may operate the shared history.
 assert.equal(s.h.move('a','vi:other','undo').status,'denied');
 assert.equal(s.h.inspect('a')?.undo,1);assert.equal(s.buffer(),'ab');assert.equal(s.calls.length,1);
 assert.equal(s.h.move('a',sibling,'undo').status,'applied');assert.equal(s.buffer(),'a');assert.equal(s.calls.at(-1)?.source.instance.viewInstanceId,sibling);
 s.open('b','vi:b',right);s.commit('b','vi:b','bb');assert.equal(s.h.inspect('a')?.redo,1);assert.equal(s.h.inspect('b')?.undo,1);
 assert.equal(s.h.move('b','vi:b','undo').status,'applied');assert.equal(s.buffer('b'),'a');assert.equal(s.buffer(),'a');
 }finally{s.h.dispose();}
});
test('DOC02C2-03 external edit ABA resets history and consumes pending capture',()=>{
 const s=setup();try{s.commit('a','vi:a','ab');const t=s.h.capture('a','vi:a',selection(2));assert.ok(t);
 for(const text of ['foreign','ab'])s.store.dispatch({type:'EDIT_DOC',docId:'a',text});
 assert.equal(s.h.commit(t,snap('abc')).status,'stale');assert.equal(s.h.move('a','vi:a','undo').status,'empty');assert.equal(s.calls.length,1);
 }finally{s.h.dispose();}
});
test('DOC02C2-04 focus/nav ABA, save lock, read-only and preview reject stale source',()=>{
 const s=setup();try{
 const t=s.h.capture('a','vi:a',selection(1));assert.ok(t);
 s.store.dispatch({type:'SET_GROUP_MODE',groupId:s.left,mode:'preview'});s.store.dispatch({type:'SET_GROUP_MODE',groupId:s.left,mode:'editor'});
 assert.equal(s.h.commit(t,snap('b')).status,'stale');
 s.store.dispatch({type:'TAB_PATCH',docId:'a',patch:{saving:true}});assert.equal(s.h.capture('a','vi:a',selection(1)),null);
 s.store.dispatch({type:'TAB_PATCH',docId:'a',patch:{saving:false}});s.writable(false);assert.equal(s.h.move('a','vi:a','undo').status,'denied');assert.equal(s.calls.length,0);
 }finally{s.h.dispose();}
});
test('DOC02C2-05 refusal preserves history; multiple authoritative edits cannot claim success',()=>{
 const s=setup();try{s.commit('a','vi:a','ab');s.decline(true);
 assert.equal(s.h.move('a','vi:a','undo').status,'declined');assert.equal(s.h.inspect('a')?.undo,1);
 s.decline(false);const t=s.h.capture('a','vi:a',selection(2));assert.ok(t);
 assert.equal(s.h.run(t,()=>{s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'x'});s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'y'});return snap('y');}).status,'unconfirmed');
 assert.equal(s.h.inspect('a')?.undo,0);assert.equal(s.buffer(),'y');
 }finally{s.h.dispose();}
});
test('DOC02C2-06 close/reopen and workspace identity ABA drop all prior records',()=>{
 const s=setup();try{s.commit('a','vi:a','ab');const before=s.store.getState().docLifecycle.a;
 s.store.dispatch({type:'CLOSE_TAB',docId:'a'});assert.equal(s.h.inspect('a'),null);s.open('a','vi:again');assert.notEqual(s.store.getState().docLifecycle.a,before);
 assert.equal(s.h.move('a','vi:again','undo').status,'empty');s.commit('a','vi:again','new');
 const key=s.store.getState().workspaceKey;s.store.dispatch({type:'SET_WORKSPACE_KEY',workspaceKey:'other'});s.store.dispatch({type:'SET_WORKSPACE_KEY',workspaceKey:key});assert.equal(s.h.inspect('a'),null);
 }finally{s.h.dispose();}
});
test('DOC02C2-07 bounded document count and disposal; oversized input stays outside controller',()=>{
 const s=setup();try{
 for(let i=0;i<MAX_HISTORY_DOCUMENTS+2;i++){const id='doc'+i,view='vi:'+id;s.open(id,view);s.commit(id,view,'ab');}
 assert.equal(s.h.count(),MAX_HISTORY_DOCUMENTS);assert.equal(s.h.inspect('doc0'),null);
 s.open('big','vi:big',s.left,'a'.repeat(1024*1024+1));assert.equal(s.h.capture('big','vi:big',selection(0)),null);
 s.h.dispose();assert.equal(s.h.count(),0);assert.equal(s.h.capture('big','vi:big',selection(0)),null);
 }finally{s.h.dispose();}
});
test('DOC02C2-08 no-op, forged callback result and invalid selection never create history',()=>{
 const s=setup();try{
 let t=s.h.capture('a','vi:a',selection(1));assert.ok(t);assert.equal(s.h.commit(t,snap('a')).status,'unchanged');assert.equal(s.calls.length,0);
 t=s.h.capture('a','vi:a',selection(1));assert.ok(t);assert.equal(s.h.run(t,()=>snap('fake')).status,'declined');assert.equal(s.h.inspect('a')?.undo,0);
 t=s.h.capture('a','vi:a',selection(1));assert.ok(t);assert.equal(s.h.commit(t,snap('😀',1)).status,'denied');assert.equal(s.calls.length,0);
 }finally{s.h.dispose();}
});

test('DOC02C3B-ownership both directions owned until external reset, eviction or denied source',()=>{
 const s=setup();try{
 assert.equal(s.h.owns('a','vi:a'),false);
 s.commit('a','vi:a','ab');assert.equal(s.h.owns('a','vi:a'),true);
 assert.equal(s.h.move('a','vi:a','redo').status,'empty');assert.equal(s.h.owns('a','vi:a'),true);
 assert.equal(s.h.move('a','vi:a','undo').status,'applied');
 assert.equal(s.h.move('a','vi:a','undo').status,'empty');assert.equal(s.h.owns('a','vi:a'),true);
 assert.equal(s.h.move('a','vi:a','redo').status,'applied');
 s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'external'});assert.equal(s.h.owns('a','vi:a'),false);
 s.commit('a','vi:a','again');s.writable(false);assert.equal(s.h.owns('a','vi:a'),false);s.writable(true);
 for(let i=0;i<MAX_HISTORY_DOCUMENTS;i++){const id='evict'+i,view='vi:'+id;s.open(id,view);s.commit(id,view,'ab');}
 assert.equal(s.h.inspect('a'),null);assert.equal(s.h.owns('a','vi:a'),false);
 }finally{s.h.dispose();}
});

test('DOC08A1-01 managed claim survives reset, denied source and LRU eviction; closes with lifecycle',()=>{
 const s=setup();try{
 assert.equal(s.h.claims('a'),false);
 s.commit('a','vi:a','ab');assert.equal(s.h.claims('a'),true);
 s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'external'});
 assert.equal(s.h.owns('a','vi:a'),false);assert.equal(s.h.claims('a'),true);
 s.writable(false);assert.equal(s.h.claims('a'),true);s.writable(true);
 for(let i=0;i<MAX_HISTORY_DOCUMENTS;i++){const id='eviction'+i,view='vi:'+id;s.open(id,view);s.commit(id,view,'ab');}
 assert.equal(s.h.inspect('a'),null);assert.equal(s.h.claims('a'),true);
 s.store.dispatch({type:'CLOSE_TAB',docId:'a'});assert.equal(s.h.claims('a'),false);
 s.open('a','vi:again');assert.equal(s.h.claims('a'),false);
 s.commit('a','vi:again','new');assert.equal(s.h.claims('a'),true);
 const key=s.store.getState().workspaceKey;s.store.dispatch({type:'SET_WORKSPACE_KEY',workspaceKey:'other'});s.store.dispatch({type:'SET_WORKSPACE_KEY',workspaceKey:key});
 assert.equal(s.h.claims('a'),false);
 }finally{s.h.dispose();}
});
test('DOC08A1-02 unexpected active mutation cannot produce a successful history entry',()=>{
 const s=setup();try{
 const t=s.h.capture('a','vi:a',selection(1));assert.ok(t);
 assert.equal(s.h.run(t,()=>{s.store.dispatch({type:'TAB_PATCH',docId:'a',patch:{buffer:'foreign'}});s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'new'});return snap('new');}).status,'unconfirmed');
 assert.equal(s.h.claims('a'),true);assert.equal(s.h.inspect('a')?.undo,0);
 }finally{s.h.dispose();}
});
