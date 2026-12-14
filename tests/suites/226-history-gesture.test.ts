import assert from 'node:assert/strict';
import {test} from 'node:test';
import {keyboardHistory,beforeInputHistory,type HistoryGestureContext} from '../../apps/shell/src/document-tools/history-gesture.ts';
import type {DocumentShortcutEvent} from '../../packages/document-tools/shortcut-policy.ts';
const ctx:HistoryGestureContext={editorTarget:true,modalOpen:false,composing:false,managedHistory:true,cancelable:true};
const key=(over:Partial<DocumentShortcutEvent>={}):DocumentShortcutEvent=>({key:'z',ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,defaultPrevented:false,isComposing:false,keyCode:90,repeat:false,altGraph:false,...over});
test('DOC02C3B-01 audited keyboard undo and redo on Windows/macOS',()=>{
 assert.equal(keyboardHistory(key(),ctx),'undo');
 assert.equal(keyboardHistory(key({ctrlKey:false,metaKey:true}),ctx),'undo');
 assert.equal(keyboardHistory(key({shiftKey:true}),ctx),'redo');
 assert.equal(keyboardHistory(key({key:'y'}),ctx),'redo');
 assert.equal(keyboardHistory(key({key:'y',shiftKey:true}),ctx),null);
});
test('DOC02C3B-02 preserve save clipboard browser and format shortcuts',()=>{
 for(const k of ['s','a','c','v','x','b','i','r','f'])assert.equal(keyboardHistory(key({key:k}),ctx),null);
 for(const over of [{altKey:true},{altGraph:true},{defaultPrevented:true},{isComposing:true},{keyCode:229},{ctrlKey:false},{metaKey:true}])assert.equal(keyboardHistory(key(over),ctx),null);
});
test('DOC02C3B-03 do not claim unowned, noncancelable, modal, noneditor or composing events',()=>{
 for(const over of [{managedHistory:false},{cancelable:false},{modalOpen:true},{editorTarget:false},{composing:true}]){
  const c={...ctx,...over};assert.equal(keyboardHistory(key(),c),null);assert.equal(beforeInputHistory('historyUndo',{defaultPrevented:false,isComposing:false},c),null);
 }
});
test('DOC02C3B-04 native cancelable history maps exactly, all other input stays native',()=>{
 const e={defaultPrevented:false,isComposing:false};
 assert.equal(beforeInputHistory('historyUndo',e,ctx),'undo');assert.equal(beforeInputHistory('historyRedo',e,ctx),'redo');
 for(const type of ['insertText','insertFromPaste','deleteContentBackward','insertCompositionText',''])assert.equal(beforeInputHistory(type,e,ctx),null);
 assert.equal(beforeInputHistory('historyUndo',{...e,isComposing:true},ctx),null);
 assert.equal(beforeInputHistory('historyRedo',{...e,defaultPrevented:true},ctx),null);
});
