import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';
import {DOCUMENT_EDIT_COMMAND_CAPABILITY as EDIT,type DocumentEditInput,type DocumentEditPatch,type DocumentSelection} from '../../packages/contracts/document-edit-command.ts';
import {prepareEditInput,applyDocumentEditPatch,resolveEditHandler} from '../../packages/document-tools/edit-transform.ts';
import {createDocumentEditBridge} from '../../apps/shell/src/document-tools/edit-command-bridge.ts';
import {createEditorHistoryController} from '../../apps/shell/src/document-tools/editor-history-controller.ts';
import {runDocumentToolEdit} from '../../apps/shell/src/document-tools/run-document-tool-edit.ts';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {createSyncStore} from '../../apps/shell/src/state/sync-store.ts';
import {planSplitLayout} from '../../apps/shell/src/state/layout-operations.ts';
import type {DocTab} from '../../apps/shell/src/state/types.ts';
import {admitsEditSource,type EditSource} from '../../apps/shell/src/state/edit-source.ts';
const owner='fixture.markdown',CAP='document.tools',sel:DocumentSelection={start:0,end:3,direction:'forward'};
const bold=(i:DocumentEditInput):DocumentEditPatch=>({start:i.selection.start,end:i.selection.end,text:'**'+i.text.slice(i.selection.start,i.selection.end)+'**',selection:{start:i.selection.start+2,end:i.selection.end+2,direction:i.selection.direction}});
const manifest=(id:string,provides:string[]):PluginManifest=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:['.md'],provides,requires:[],requestedPermissions:['workspace.ui'],activationEvents:[],entrypoints:{client:'./client.ts'}});
const tools={apiVersion:1,extensions:['.md'],commands:[{id:'bold',label:'加粗',kind:'edit',modes:['editor']}]};
async function setup(handler:unknown=bold,opts:{writable?:boolean;trusted?:boolean;decline?:boolean;missing?:boolean}={}){
 const runtime=createPluginRuntime();
 const provides=opts.missing?[CAP]:[CAP,EDIT];
 assert.ok(runtime.register(manifest(owner,provides),{capabilities:{[CAP]:tools,[EDIT]:{apiVersion:1,handlers:{bold:handler}}}}).ok);await runtime.activate(owner);
 let state=INITIAL_STATE;const left=state.focusedGroupId;
 const tab:DocTab={docId:'doc',projectId:null,path:'a.md',title:'a',extension:'.md',mode:'demo',sessionId:null,viewId:null,buffer:'abc\r\nxyz',dirty:false,documentState:'DEMO',baseVersion:null,revision:0,saving:false,lastStatus:null,errorCode:null};
 state=workspaceReducer(state,{type:'OPEN_VIEW_INSTANCE',tab,groupId:left,viewInstanceId:'vi:origin',hostViewId:null});
 state=workspaceReducer(state,{type:'SET_GROUP_MODE',groupId:left,mode:'editor'});
 state=workspaceReducer(state,{type:'FOCUS_GROUP',groupId:left});
 const store=createSyncStore(workspaceReducer,state),calls:{docId:string;text:string;source:EditSource}[]=[];
 const bridge=createDocumentEditBridge({runtime,trustedOwners:new Set(opts.trusted===false?[]:[owner]),getState:store.getState,subscribe:store.subscribe,contextFor:(_s,t)=>({context:{extension:t.extension,kind:'text',mode:'editor',writable:opts.writable!==false}}),editDoc(docId,text,source){assert.ok(admitsEditSource(store.getState(),docId,source,'edit'));calls.push({docId,text,source});if(!opts.decline)store.dispatch({type:'EDIT_DOC',docId,text});}});
 return {runtime,store,bridge,calls,left};
}
test('DOC02A-01 patch respects UTF-16, CRLF, BOM, unchanged suffix and rejects invalid/accessor results',()=>{
 const i=prepareEditInput('abc\r\nxyz',sel);assert.ok(i);assert.deepEqual(applyDocumentEditPatch(i,bold(i)),{text:'**abc**\r\nxyz',selection:{start:2,end:5,direction:'forward'}});
 assert.equal(prepareEditInput('😀',{start:1,end:2,direction:'none'}),null);
 assert.equal(prepareEditInput('a\r\nb',{start:2,end:2,direction:'none'}),null);
 const bom=prepareEditInput('\uFEFFabc',sel);assert.ok(bom);assert.equal(applyDocumentEditPatch(bom,{start:0,end:1,text:'',selection:{start:0,end:0,direction:'none'}}),null);
 let reads=0;const bad={...bold(i),get text(){reads++;return 'bad';}};
 assert.equal(applyDocumentEditPatch(i,bad),null);assert.equal(reads,0);
 assert.equal(resolveEditHandler({apiVersion:1,handlers:Object.create({bold})},'bold'),null);
});
test('DOC02A-02 one-shot owner command uses existing source-aware edit port once, local dirty buffer only',async()=>{
 const h=await setup();try{
 const t=h.bridge.capture(owner,'bold',sel);assert.ok(t);
 assert.deepEqual(h.bridge.execute(t),{status:'applied',selection:{start:2,end:5,direction:'forward'}});
 assert.equal(h.calls.length,1);assert.equal(h.calls[0].source.instance.viewInstanceId,'vi:origin');
 assert.equal(h.store.getState().tabs.find(x=>x.docId==='doc')?.buffer,'**abc**\r\nxyz');
 assert.equal(h.store.getState().tabs.find(x=>x.docId==='doc')?.dirty,true);
 assert.equal(h.bridge.execute(t).status,'stale');assert.equal(h.calls.length,1);
 }finally{h.bridge.dispose();}
});
test('DOC02A-03 content ABA, focus ABA, plugin deactivation/reactivation revoke captured intent',async()=>{
 const h=await setup();try{
 let t=h.bridge.capture(owner,'bold',sel);assert.ok(t);
 h.store.dispatch({type:'EDIT_DOC',docId:'doc',text:'different'});h.store.dispatch({type:'EDIT_DOC',docId:'doc',text:'abc\r\nxyz'});
 assert.equal(h.bridge.execute(t).status,'stale');
 const plan=planSplitLayout(h.store.getState(),{groupId:h.left,orientation:'horizontal'});assert.ok(plan.ok);h.store.dispatch(plan.action);h.store.dispatch({type:'FOCUS_GROUP',groupId:h.left});
 t=h.bridge.capture(owner,'bold',sel);assert.ok(t);h.store.dispatch({type:'FOCUS_GROUP',groupId:plan.action.newGroupId});h.store.dispatch({type:'FOCUS_GROUP',groupId:h.left});
 assert.equal(h.bridge.execute(t).status,'stale');
 t=h.bridge.capture(owner,'bold',sel);assert.ok(t);await h.runtime.deactivate(owner);await h.runtime.activate(owner);assert.equal(h.bridge.execute(t).status,'stale');assert.equal(h.calls.length,0);
 }finally{h.bridge.dispose();}
});
test('DOC02A-04 denied unknown owner, read-only, missing capability, preview, save lock and disposed',async()=>{
 for(const opts of [{writable:false},{trusted:false},{missing:true}]){const h=await setup(bold,opts);assert.equal(h.bridge.capture(owner,'bold',sel),null);assert.equal(h.calls.length,0);h.bridge.dispose();}
 const h=await setup();try{
 assert.equal(h.bridge.capture('fixture.other','bold',sel),null);
 h.store.dispatch({type:'SET_GROUP_MODE',groupId:h.left,mode:'preview'});assert.equal(h.bridge.capture(owner,'bold',sel),null);
 h.store.dispatch({type:'SET_GROUP_MODE',groupId:h.left,mode:'editor'});h.store.dispatch({type:'TAB_PATCH',docId:'doc',patch:{saving:true}});assert.equal(h.bridge.capture(owner,'bold',sel),null);
 }finally{h.bridge.dispose();}
 assert.equal(h.bridge.capture(owner,'bold',sel),null);
});
test('DOC02A-05 invalid/throwing/async handler and refused edit never claim success or retry',async()=>{
 for(const handler of [()=>({start:999,end:999,text:'bad',selection:sel}),()=>{throw Error('private');},async()=>{throw Error('private');}]){
 const h=await setup(handler);try{const t=h.bridge.capture(owner,'bold',sel);assert.ok(t);assert.equal(h.bridge.execute(t).status,'invalid');assert.equal(h.calls.length,0);}finally{h.bridge.dispose();}
 }
 const h=await setup(bold,{decline:true});try{const t=h.bridge.capture(owner,'bold',sel);assert.ok(t);assert.equal(h.bridge.execute(t).status,'unconfirmed');assert.equal(h.calls.length,1);assert.equal(h.bridge.execute(t).status,'stale');}finally{h.bridge.dispose();}
});
test('DOC02A-06 handler-side focus/content mutation revokes admission before commit',async()=>{
 let mutate=()=>{};const h=await setup((input:DocumentEditInput)=>{mutate();return bold(input);});
 try{mutate=()=>h.store.dispatch({type:'EDIT_DOC',docId:'doc',text:'other'});const t=h.bridge.capture(owner,'bold',sel);assert.ok(t);assert.equal(h.bridge.execute(t).status,'stale');assert.equal(h.calls.length,0);assert.equal(h.store.getState().tabs.find(x=>x.docId==='doc')?.buffer,'other');}finally{h.bridge.dispose();}
});

test('DOC03B-01 native and format edits use same authoritative ledger and preserve mixed line endings',async()=>{
 const s=await setup(),buffer=()=>s.store.getState().tabs.find(t=>t.docId==='doc')?.buffer??null;
 const h=createEditorHistoryController({getState:s.store.getState,subscribe:s.store.subscribe,writable:()=>true,editDoc(id,text,source){assert.ok(admitsEditSource(s.store.getState(),id,source,'edit'));s.store.dispatch({type:'EDIT_DOC',docId:id,text});}});
 try{
 const t=h.capture('doc','vi:origin',{start:8,end:8,direction:'none'});assert.ok(t);
 assert.equal(h.commit(t,{text:'abc\r\nxyz!',selection:{start:9,end:9,direction:'none'}}).status,'applied');
 const result=runDocumentToolEdit({bridge:s.bridge,history:h,readBuffer:buffer},{owner,commandId:'bold',docId:'doc',viewInstanceId:'vi:origin',selection:sel});
 assert.deepEqual(result,{status:'applied',selection:{start:2,end:5,direction:'forward'}});
 assert.equal(buffer(),'**abc**\r\nxyz!');assert.equal(s.calls.length,1);assert.equal(h.inspect('doc')?.undo,2);
 assert.equal(h.move('doc','vi:origin','undo').status,'applied');assert.equal(buffer(),'abc\r\nxyz!');
 assert.equal(h.move('doc','vi:origin','undo').status,'applied');assert.equal(buffer(),'abc\r\nxyz');
 assert.equal(h.move('doc','vi:origin','redo').status,'applied');assert.equal(h.move('doc','vi:origin','redo').status,'applied');assert.equal(buffer(),'**abc**\r\nxyz!');
 }finally{h.dispose();s.bridge.dispose();}
});
test('DOC03B-02 denied owner, invalid selection and refused edit never bypass the shared port',async()=>{
 const s=await setup(bold,{decline:true}),buffer=()=>s.store.getState().tabs.find(t=>t.docId==='doc')?.buffer??null;
 const h=createEditorHistoryController({getState:s.store.getState,subscribe:s.store.subscribe,writable:()=>true,editDoc(){assert.fail('no fallback');}});
 try{
 const request={owner,commandId:'bold',docId:'doc',viewInstanceId:'vi:origin',selection:sel};
 const port={bridge:s.bridge,history:h,readBuffer:buffer};
 assert.equal(runDocumentToolEdit(port,{...request,owner:'fixture.other'}).status,'denied');
 assert.equal(runDocumentToolEdit(port,{...request,selection:{start:4,end:4,direction:'none'}}).status,'denied');
 assert.equal(runDocumentToolEdit(port,{...request,viewInstanceId:'vi:wrong'}).status,'denied');
 assert.equal(s.calls.length,0);
 assert.equal(runDocumentToolEdit(port,request).status,'declined');
 assert.equal(s.calls.length,1);assert.equal(buffer(),'abc\r\nxyz');assert.equal(h.inspect('doc')?.undo,0);
 }finally{h.dispose();s.bridge.dispose();}
});
