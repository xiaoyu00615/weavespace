import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reconcileNativeTextareaInput as reconcile} from '../../packages/document-tools/native-input-text.ts';
import {textareaValue} from '../../packages/document-tools/textarea-selection.ts';

test('DOC02C1-01 append preserves mixed CRLF/CR/LF, BOM and Unicode',()=>{
 const before='\uFEFFfirst\r\nsecond\rthird\nlast 😀',dom=textareaValue(before)+'!';
 assert.equal(reconcile(before,dom,dom.length),before+'!');
});
test('DOC02C1-02 middle replacement preserves untouched ranges and surrogate pairs',()=>{
 const before='a\r\n😀\rb\nc';
 assert.equal(reconcile(before,'a\n😁\nb\nc',4),'a\r\n😁\rb\nc');
 assert.equal(reconcile(before,'a\n中文\nb\nc',4),'a\r\n中文\rb\nc');
 assert.equal(reconcile(before,'a\n\nb\nc',2),'a\r\n\rb\nc');
});
test('DOC02C1-03 caret resolves identical normalized line runs',()=>{
 const before='a\r\n\rb';
 assert.equal(reconcile(before,'a\nb',1),'a\rb');
 assert.equal(reconcile(before,'a\nb',2),'a\r\nb');
});
test('DOC02C1-04 inserted LF and bare CR adjacency retain logical lines',()=>{
 for(const [before,after,caret,expected] of [
  ['a\rb','a\n\nb',3,'a\r\n\nb'],
  ['a\rX\nb','a\n\nb',2,'a\r\n\nb'],
  ['a\r\nb','a\n\nb',2,'a\n\r\nb'],
 ] as const){
  const actual=reconcile(before,after,caret);
  assert.equal(actual,expected);assert.equal(textareaValue(actual),after);
 }
});
test('DOC02C1-05 no-op preserves raw text and LF-only path preserves native input',()=>{
 const before='a\r\nb\rc';
 assert.equal(reconcile(before,textareaValue(before),0),before);
 assert.equal(reconcile('a\nb','a\n中文😀',7),'a\n中文😀');
 assert.equal(reconcile(before,'',0),'');
});
test('DOC02C1-06 large native documents are not subject to tool edit limit',()=>{
 const before='a'.repeat(1024*1024+10)+'\r\nb',after=textareaValue(before)+'!';
 assert.equal(reconcile(before,after,after.length),before+'!');
});
test('DOC02C1-07 fallback when caret is not an edit boundary',()=>{
 const before='a\r\nb\rc';
 assert.equal(reconcile(before,'a\nB\nc',0),'a\r\nB\rc');
 assert.equal(reconcile(before,'a\nB\nc',NaN),'a\r\nB\rc');
});
test('DOC02C1-08 normalized result equals native edit for all fixture ranges',()=>{
 const before='a\r\n\r😀\n中\rX\nz',old=textareaValue(before);
 const boundary=(s:string,i:number)=>!(s.charCodeAt(i-1)>=0xd800&&s.charCodeAt(i-1)<=0xdbff&&s.charCodeAt(i)>=0xdc00&&s.charCodeAt(i)<=0xdfff);
 for(let start=0;start<=old.length;start++)for(let end=start;end<=old.length;end++){
  if(!boundary(old,start)||!boundary(old,end))continue;
  for(const insert of ['','a','\n','\n\n','😁','中\n']){
   const after=old.slice(0,start)+insert+old.slice(end);
   assert.equal(textareaValue(reconcile(before,after,start+insert.length)),after,JSON.stringify({start,end,insert}));
  }
 }
});
