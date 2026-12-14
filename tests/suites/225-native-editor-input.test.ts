import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createNativeEditorInput,type NativeTextSnapshot} from '../../apps/shell/src/document-tools/native-editor-input.ts';
import {createEditorHistoryController} from '../../apps/shell/src/document-tools/editor-history-controller.ts';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {createSyncStore} from '../../apps/shell/src/state/sync-store.ts';
import {captureEditSource,admitsEditSource,type EditSource} from '../../apps/shell/src/state/edit-source.ts';
import type {DocTab} from '../../apps/shell/src/state/types.ts';
import {textareaValue} from '../../packages/document-tools/textarea-selection.ts';
const dom=(value:string,start=value.length,end=start):NativeTextSnapshot=>({value,selection:{start,end,direction:'none'}});
function setup(initial='a\r\nb'){
 const store=createSyncStore(workspaceReducer,INITIAL_STATE),group=store.getState().focusedGroupId,id='a',view='vi:a';
 const tab:DocTab={docId:id,projectId:null,path:'a.md',title:'a',extension:'.md',mode:'demo',sessionId:null,viewId:null,buffer:initial,dirty:false,documentState:'DEMO',baseVersion:null,revision:0,saving:false,lastStatus:null,errorCode:null};
 store.dispatch({type:'OPEN_VIEW_INSTANCE',tab,groupId:group,viewInstanceId:view,hostViewId:null});store.dispatch({type:'SET_GROUP_MODE',groupId:group,mode:'editor'});store.dispatch({type:'FOCUS_GROUP',groupId:group});
 const buffer=()=>store.getState().tabs.find(t=>t.docId===id)!.buffer;
 let calls=0,decline=false;
 const edit=(text:string,source:EditSource)=>{assert.ok(admitsEditSource(store.getState(),id,source,'edit'));calls++;if(!decline)store.dispatch({type:'EDIT_DOC',docId:id,text});};
 const h=createEditorHistoryController({getState:store.getState,subscribe:store.subscribe,writable:()=>true,editDoc:(_id,text,source)=>edit(text,source)});
 const input=createNativeEditorInput({history:()=>h,read(){const s=store.getState(),source=captureEditSource(s,id,view);return source&&admitsEditSource(s,id,source,'edit')&&!s.tabs[0].saving?{text:buffer(),source}:null;},edit});
 const stop=store.subscribe(()=>input.observe());input.markRendered(initial);
 return {input,h,store,buffer,group,stop,calls:()=>calls,decline:()=>{decline=true;}};
}
test('DOC02C3A-01 native beforeinput and input record exact raw text and pre/post selection',()=>{
 const s=setup();try{
 s.input.beforeInput(dom('a\nb',2,3),'insertText',false);
 assert.equal(s.input.input(dom('a\n中',3),'insertText',false),'recorded');
 assert.equal(s.buffer(),'a\r\n中');assert.equal(s.calls(),1);
 assert.deepEqual(s.h.move('a','vi:a','undo'),{status:'applied',selection:{start:3,end:4,direction:'none'}});
 assert.equal(s.buffer(),'a\r\nb');assert.equal(s.calls(),2);
 assert.deepEqual(s.h.move('a','vi:a','redo'),{status:'applied',selection:{start:4,end:4,direction:'none'}});
 }finally{s.stop();s.h.dispose();}
});
test('DOC02C3A-02 / DOC08A1 native history allowed before managed claim, blocked after',()=>{
 const s=setup();try{
 assert.equal(s.input.input(dom('a\nbc'),'insertText',false),'native');
 assert.equal(s.buffer(),'a\r\nbc');assert.equal(s.calls(),1);
 s.input.beforeInput(dom('a\nbc'),'historyUndo',false);
 assert.equal(s.input.input(dom('a\nb'),'historyUndo',false),'native');
 assert.equal(s.buffer(),'a\r\nb');assert.equal(s.calls(),2);
 s.input.beforeInput(dom('a\nb'),'insertText',false);
 assert.equal(s.input.input(dom('a\nbd'),'insertText',false),'recorded');
 s.input.beforeInput(dom('a\nbd'),'historyUndo',false);
 assert.equal(s.input.input(dom('a\nb'),'historyUndo',false),'ignored');
 assert.equal(s.buffer(),'a\r\nbd');assert.equal(s.h.inspect('a')?.undo,1);assert.equal(s.calls(),3);
 s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'foreign'});
 assert.equal(s.input.input(dom('a\nb'),'historyRedo',false),'ignored');assert.equal(s.buffer(),'foreign');assert.equal(s.calls(),3);
 }finally{s.stop();s.h.dispose();}
});
test('DOC02C3A-03 composition preserves normal edits and does not add managed history',()=>{
 const s=setup();try{
 s.input.compositionStart();
 s.input.beforeInput(dom('a\nb'),'insertCompositionText',true);
 assert.equal(s.input.input(dom('a\nb中'),'insertCompositionText',true),'native');
 s.input.beforeInput(dom('a\nb中'),'insertCompositionText',true);
 assert.equal(s.input.input(dom('a\nb中文'),'insertCompositionText',true),'native');
 s.input.compositionEnd();assert.equal(s.buffer(),'a\r\nb中文');assert.equal(s.calls(),2);assert.equal(s.h.inspect('a'),null);
 s.input.beforeInput(dom('a\nb中文'),'insertText',false);
 assert.equal(s.input.input(dom('a\nb中文!'),'insertText',false),'recorded');assert.equal(s.h.inspect('a')?.undo,1);
 }finally{s.stop();s.h.dispose();}
});
test('DOC02C3A-04 stale pre-input buffer never overwrites intervening external edit',()=>{
 const s=setup();try{
 s.input.beforeInput(dom('a\nb'),'insertText',false);s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'external'});
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');assert.equal(s.buffer(),'external');assert.equal(s.calls(),0);
 }finally{s.stop();s.h.dispose();}
});
test('DOC02C3A-05 declined recorded edit is never retried via fallback',()=>{
 const s=setup();try{
 s.input.beforeInput(dom('a\nb'),'insertText',false);s.decline();
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'unconfirmed');assert.equal(s.buffer(),'a\r\nb');assert.equal(s.calls(),1);
 }finally{s.stop();s.h.dispose();}
});
test('DOC02C3A-06 large ordinary native input stays editable without history',()=>{
 const before='a'.repeat(1024*1024+1)+'\r\nb',s=setup(before),value=textareaValue(before);
 try{s.input.beforeInput(dom(value),'insertText',false);assert.equal(s.input.input(dom(value+'!'),'insertText',false),'native');assert.equal(s.buffer(),before+'!');assert.equal(s.calls(),1);assert.equal(s.h.count(),0);}finally{s.stop();s.h.dispose();}
});
test('DOC02C3A-07 / DOC08A2 blur invalidates pending capture and save lock rejects changes',()=>{
 const s=setup();try{
 s.input.beforeInput(dom('a\nb'),'insertText',false);s.input.blur();
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');assert.equal(s.h.count(),0);assert.equal(s.calls(),0);
 s.input.beforeInput(dom('a\nb'),'insertText',false);
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'recorded');
 s.store.dispatch({type:'TAB_PATCH',docId:'a',patch:{saving:true}});
 assert.equal(s.input.input(dom('a\nb!?'),'insertText',false),'ignored');assert.equal(s.calls(),1);
 }finally{s.stop();s.h.dispose();}
});

test('DOC08A1-03 stale preinput DOM never overwrites a newer authoritative buffer',()=>{
 const s=setup();try{
 s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'newer'});
 s.input.beforeInput(dom('a\nb'),'insertText',false);
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');
 assert.equal(s.buffer(),'newer');assert.equal(s.calls(),0);
 }finally{s.stop();s.h.dispose();}
});

test('DOC08A2-01 pending non-recorded input cannot survive buffer or admission ABA',()=>{
 for(const reason of ['buffer','save','preview','nav'] as const){
  const s=setup();try{
   s.input.compositionStart();s.input.beforeInput(dom('a\nb'),'insertCompositionText',true);
   if(reason==='buffer'){for(const text of ['foreign','a\r\nb'])s.store.dispatch({type:'EDIT_DOC',docId:'a',text});}
   if(reason==='save'){for(const saving of [true,false])s.store.dispatch({type:'TAB_PATCH',docId:'a',patch:{saving}});}
   if(reason==='preview'){for(const mode of ['preview','editor'] as const)s.store.dispatch({type:'SET_GROUP_MODE',groupId:s.group,mode});}
   if(reason==='nav'){for(const key of ['plugins','projects'] as const)s.store.dispatch({type:'SET_NAV_KEY',key});}
   assert.equal(s.input.input(dom('a\nb中'),'insertCompositionText',true),'ignored',reason);
   assert.equal(s.buffer(),'a\r\nb');assert.equal(s.calls(),0);
   s.input.compositionEnd();s.input.beforeInput(dom('a\nb'),'insertText',false);
   assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'recorded');assert.equal(s.calls(),1);
  }finally{s.stop();s.h.dispose();}
 }
});
test('DOC08A2-02 input-only events need a still-current committed render, including ABA',()=>{
 const s=setup();try{
 s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'newer'});
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');
 s.store.dispatch({type:'EDIT_DOC',docId:'a',text:'a\r\nb'});
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');
 s.input.markRendered('foreign');assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');
 s.input.markRendered('a\r\nb');assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'native');
 assert.equal(s.buffer(),'a\r\nb!');assert.equal(s.calls(),1);
 }finally{s.stop();s.h.dispose();}
});
test('DOC08A2-03 invalidated history ticket or mismatched input type cannot fall back to direct edit',()=>{
 const s=setup();try{
 s.input.beforeInput(dom('a\nb'),'insertText',false);
 assert.ok(s.h.capture('a','vi:a',{start:0,end:0,direction:'none'}));
 assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'ignored');
 s.input.beforeInput(dom('a\nb'),'insertText',false);
 assert.equal(s.input.input(dom('a\nb!'),'insertFromPaste',false),'ignored');
 assert.equal(s.calls(),0);assert.equal(s.buffer(),'a\r\nb');
 }finally{s.stop();s.h.dispose();}
});

test('DOC08A3-01 blur does not release composition tool gate; explicit end or fresh normal input does',()=>{
 const s=setup();try{
 s.input.compositionStart();const epoch=s.input.compositionEpoch();assert.equal(s.input.isComposing(),true);
 s.input.blur();assert.equal(s.input.isComposing(),true);assert.equal(s.input.compositionEpoch(),epoch);
 s.input.compositionEnd();assert.equal(s.input.isComposing(),false);
 s.input.compositionStart();assert.equal(s.input.compositionEpoch(),epoch+1);s.input.blur();
 s.input.beforeInput(dom('a\nb'),'insertText',false);
 assert.equal(s.input.isComposing(),false);assert.equal(s.input.input(dom('a\nb!'),'insertText',false),'recorded');
 }finally{s.stop();s.h.dispose();}
});
test('DOC08A3-02 compositionend before final input preserves admitted pending native event',()=>{
 const s=setup();try{
 s.input.compositionStart();
 s.input.beforeInput(dom('a\nb'),'insertCompositionText',true);
 s.input.compositionEnd();
 assert.equal(s.input.input(dom('a\nb中文'),'insertCompositionText',false),'native');
 assert.equal(s.buffer(),'a\r\nb中文');assert.equal(s.calls(),1);assert.equal(s.input.isComposing(),false);
 }finally{s.stop();s.h.dispose();}
});
