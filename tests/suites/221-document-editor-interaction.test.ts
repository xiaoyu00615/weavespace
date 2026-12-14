import assert from 'node:assert/strict';
import {test} from 'node:test';
import {captureTextareaSelection,restoreTextareaSelection,textareaValue} from '../../packages/document-tools/textarea-selection.ts';
import {createEditHistory,EDIT_HISTORY_MAX_STEPS,EDIT_HISTORY_MAX_UNITS,type EditSnapshot} from '../../packages/document-tools/edit-history.ts';
import {resolveDocumentShortcut,canonicalDocumentShortcut,type DocumentShortcutEvent} from '../../packages/document-tools/shortcut-policy.ts';
const s=(start:number,end=start,direction:'forward'|'backward'|'none'='none')=>({start,end,direction});
const snap=(text:string,start=0,end=start):EditSnapshot=>({text,selection:s(start,end)});
test('DOC02B-01 native LF offsets roundtrip mixed CRLF/bare CR, Unicode and backwards range',()=>{
 const text='\uFEFFa\r\n😀\rb\nc',dom=textareaValue(text);
 assert.equal(dom,'\uFEFFa\n😀\nb\nc');
 const selection=s(3,6,'backward');const actual=captureTextareaSelection(text,dom,selection,false);
 assert.deepEqual(actual,s(4,7,'backward'));assert.deepEqual(restoreTextareaSelection(text,dom,actual,false),selection);
 for(let n=0;n<=dom.length;n++){const x=captureTextareaSelection(text,dom,s(n),false);if(x)assert.deepEqual(restoreTextareaSelection(text,dom,x,false),s(n));}
 assert.equal(captureTextareaSelection(text,dom,s(4),false),null);
 assert.equal(restoreTextareaSelection(text,dom,s(3),false),null);
});
test('DOC02B-02 selection refuses stale DOM, composing, invalid offset and oversized buffer',()=>{
 assert.equal(captureTextareaSelection('abc','abd',s(1),false),null);
 assert.equal(captureTextareaSelection('abc','abc',s(1),true),null);
 assert.equal(restoreTextareaSelection('abc','abc',s(1),true),null);
 assert.equal(restoreTextareaSelection('abc','old',s(1),false),null);
 assert.equal(captureTextareaSelection('abc','abc',s(4),false),null);
 const big='a'.repeat(1024*1024+1);assert.equal(captureTextareaSelection(big,big,s(0),false),null);
});
test('DOC02B-03 unified confirmed input and format history, exact selection and redo',()=>{
 const h=createEditHistory('a');
 assert.equal(h.record(snap('a',1),snap('abc',3),'abc'),'recorded');
 assert.equal(h.record(snap('abc',0,3),snap('**abc**',2,5),'**abc**'),'recorded');
 let p=h.prepare('undo','**abc**');assert.ok(p);assert.deepEqual(p.snapshot,snap('abc',0,3));
 assert.equal(h.complete(p.ticket,'abc'),'applied');assert.equal(h.complete(p.ticket,'abc'),'stale');
 p=h.prepare('undo','abc');assert.ok(p);assert.deepEqual(p.snapshot,snap('a',1));assert.equal(h.complete(p.ticket,'a'),'applied');
 p=h.prepare('redo','a');assert.ok(p);assert.deepEqual(p.snapshot,snap('abc',3));assert.equal(h.complete(p.ticket,'abc'),'applied');
 p=h.prepare('redo','abc');assert.ok(p);assert.deepEqual(p.snapshot,snap('**abc**',2,5));assert.equal(h.complete(p.ticket,'**abc**'),'applied');
 assert.deepEqual(h.inspect(),{undo:2,redo:0,units:14,tracked:true});
});
test('DOC02B-04 refused undo, one-use plan, new edit clears redo; unexpected change resets',()=>{
 const h=createEditHistory('a');h.record(snap('a'),snap('b'),'b');
 let p=h.prepare('undo','b');assert.ok(p);assert.equal(h.complete(p.ticket,'b'),'declined');assert.equal(h.inspect().undo,1);
 p=h.prepare('undo','b');assert.ok(p);assert.equal(h.complete(p.ticket,'a'),'applied');
 assert.equal(h.inspect().redo,1);h.record(snap('a'),snap('c'),'c');assert.equal(h.inspect().redo,0);
 p=h.prepare('undo','c');assert.ok(p);assert.equal(h.complete(p.ticket,'external'),'stale');assert.equal(h.inspect().undo,0);
 assert.equal(h.prepare('undo','external'),null);
 h.record(snap('external'),snap('next'),'next');p=h.prepare('undo','next');assert.ok(p);h.reset('next');assert.equal(h.complete(p.ticket,'external'),'stale');
});
test('DOC02B-05 bounded history steps/memory, no unconfirmed input or stale history across external reset',()=>{
 const h=createEditHistory('0');for(let i=1;i<100;i++)h.record(snap(String(i-1)),snap(String(i)),String(i));
 assert.equal(h.inspect().undo,EDIT_HISTORY_MAX_STEPS);
 const a='a'.repeat(800000),b='b'.repeat(800000),c='c'.repeat(800000);
 h.reset(a);h.record(snap(a),snap(b),b);h.record(snap(b),snap(c),c);
 assert.equal(h.inspect().undo,1);assert.ok(h.inspect().units<=EDIT_HISTORY_MAX_UNITS);
 assert.equal(h.record(snap(c),snap(b),c),'reset');assert.equal(h.inspect().undo,0);
 h.reset('x');h.record(snap('x'),snap('y'),'y');assert.equal(h.prepare('undo','new'),null);assert.equal(h.inspect().undo,0);
 h.reset('a'.repeat(1024*1024+1));assert.equal(h.inspect().tracked,false);
});
const ev=(overrides:Partial<DocumentShortcutEvent>={}):DocumentShortcutEvent=>({key:'b',ctrlKey:true,metaKey:false,shiftKey:false,altKey:false,defaultPrevented:false,isComposing:false,keyCode:66,repeat:false,altGraph:false,...overrides});
const ctx={editorTarget:true,modalOpen:false,composing:false,managedHistory:true};
const candidates=[{key:'fixture.md:bold',shortcut:'Ctrl+B',available:true},{key:'fixture.md:italic',shortcut:'Meta+I',available:true}];
test('DOC02B-06 shortcuts only exact editor target, no IME/AltGraph/repeat/modal/consumed keys',()=>{
 assert.deepEqual(resolveDocumentShortcut(ev(),candidates,ctx),{kind:'command',key:'fixture.md:bold'});
 assert.deepEqual(resolveDocumentShortcut(ev({key:'i',ctrlKey:false,metaKey:true}),candidates,ctx),{kind:'command',key:'fixture.md:italic'});
 for(const event of [ev({isComposing:true}),ev({keyCode:229}),ev({defaultPrevented:true}),ev({altGraph:true}),ev({repeat:true}),ev({altKey:true}),ev({metaKey:true})])assert.equal(resolveDocumentShortcut(event,candidates,ctx).kind,'none');
 for(const context of [{...ctx,modalOpen:true},{...ctx,editorTarget:false},{...ctx,composing:true}])assert.equal(resolveDocumentShortcut(ev(),candidates,context).kind,'none');
 assert.equal(resolveDocumentShortcut(ev(),[{...candidates[0],available:false}],ctx).kind,'none');
});
test('DOC02B-07 save/native/browser reserved; history has exclusive priority; duplicate chords refuse both',()=>{
 for(const key of ['s','a','c','x','v','p','f','r','w','1','F1'])assert.equal(resolveDocumentShortcut(ev({key}),[{key:'bad',shortcut:'Ctrl+'+key.toUpperCase(),available:true}],ctx).kind,'reserved');
 assert.deepEqual(resolveDocumentShortcut(ev({key:'z'}),[],ctx),{kind:'history',direction:'undo'});
 assert.deepEqual(resolveDocumentShortcut(ev({key:'z',shiftKey:true}),[],ctx),{kind:'history',direction:'redo'});
 assert.deepEqual(resolveDocumentShortcut(ev({key:'y'}),[],ctx),{kind:'history',direction:'redo'});
 assert.equal(resolveDocumentShortcut(ev({key:'z'}),[],{...ctx,managedHistory:false}).kind,'reserved');
 assert.equal(resolveDocumentShortcut(ev(),[candidates[0],{...candidates[0],key:'other:bold',available:false}],ctx).kind,'conflict');
 assert.equal(canonicalDocumentShortcut('Shift+Ctrl+B'),'Ctrl+Shift+B');assert.equal(canonicalDocumentShortcut('Ctrl+Ctrl+B'),null);
});
