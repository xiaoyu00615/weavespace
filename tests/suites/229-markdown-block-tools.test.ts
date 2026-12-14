import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
import {parseMarkdown} from '../../packages/markdown/index.ts';
function edit(id:string,text:string,start=0,end=text.length){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[id](input);return patch?applyDocumentEditPatch(input,patch):null;
}
test('DOC04B-01 headings one through six, conversion and paragraph reset',()=>{
 for(let n=1;n<=6;n++){
  const result=edit('heading-'+n,'# abc',2,5);assert.ok(result);
  assert.equal(result.text,'#'.repeat(n)+' abc');
  assert.deepEqual(result.selection,{start:n+1,end:n+4,direction:'backward'});
  const parsed=parseMarkdown(result.text)[0];assert.equal(parsed.kind,'heading');
  if(parsed.kind==='heading')assert.equal(parsed.level,n);
  assert.equal(edit('paragraph',result.text,0,result.text.length)?.text,'abc');
 }
});
test('DOC04B-02 multiline ordered/unordered conversion, toggle, blanks, EOL and indentation',()=>{
 const text='  a\r\nb\n\nc',result=edit('ordered',text);assert.ok(result);
 assert.equal(result.text,'  1. a\r\n2. b\n\n3. c');
 assert.equal(edit('unordered',result.text)?.text,'  - a\r\n- b\n\n- c');
 assert.equal(edit('ordered',result.text)?.text,text);
 assert.equal(edit('quote','a\r\nb\n')?.text,'> a\r\n> b\n');
 assert.equal(edit('quote','> a\r\n> b\n')?.text,'a\r\nb\n');
});
test('DOC04B-03 exact selected lines, trailing boundary, BOM and caret remap',()=>{
 assert.deepEqual(edit('heading-2','abc\r\nxyz',1,1),{text:'## abc\r\nxyz',selection:{start:4,end:4,direction:'none'}});
 assert.equal(edit('unordered','abc\r\nxyz',0,5)?.text,'- abc\r\nxyz');
 assert.equal(edit('heading-1','\uFEFF😀',0,3)?.text,'\uFEFF# 😀');
 assert.equal(edit('heading-1','',0,0)?.text,'# 文字');
 assert.deepEqual(edit('quote','',0,0)?.selection,{start:2,end:4,direction:'backward'});
});
test('DOC04B-04 protect fenced code, tables, nested syntax, rules and legacy CR',()=>{
 const fence=String.fromCharCode(96,96,96);
 for(const text of [fence+'\na\n'+fence,'| a | b |','> > nested','---','a\rb'])assert.equal(edit('heading-1',text),null);
 assert.equal(edit('ordered','x\n'+fence+'\na\n'+fence+'\nz',6,7),null);
});
test('DOC04B-05 actual parser supports emitted quote and lists',()=>{
 for(const [id,kind] of [['quote','quote'],['unordered','list'],['ordered','list']] as const){
  const result=edit(id,'abc\nxyz');assert.ok(result);
  const ast=parseMarkdown(result.text);assert.equal(ast[0].kind,kind);
  if(ast[0].kind==='list'){assert.equal(ast[0].items.length,2);assert.equal(ast[0].ordered,id==='ordered');}
 }
});

test('DOC04B-R1-01 selected line traversal preserves exact exclusive boundary for every line',()=>{
 const text='a\r\nb\nc\r\nd',starts=[0,3,5,8];
 for(let first=0;first<starts.length;first++){
  for(let last=first;last<starts.length;last++){
   const end=last+1<starts.length?starts[last+1]:text.length;
   const result=edit('heading-1',text,starts[first],end);
   assert.ok(result);
   const expected=text.split(/(\r\n|\n)/).map((part,i)=>i%2===0&&i/2>=first&&i/2<=last?'# '+part:part).join('');
   assert.equal(result.text,expected,'range '+first+'..'+last);
   assert.equal(result.selection.direction,'backward');
   assert.equal(result.selection.start,starts[first]+2);
   assert.equal(result.selection.end,end+2*(last-first+1));
  }
 }
 assert.equal(edit('heading-1',text,5,5)?.text,'a\r\nb\n# c\r\nd');
 assert.equal(edit('heading-1','a\n',2,2)?.text,'a\n# 文字');
});
