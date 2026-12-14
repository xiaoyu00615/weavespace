import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {parseMarkdown} from '../../packages/markdown/index.ts';
import {markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
function edit(id:string,text:string,start=0,end=start){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[id](input);return patch?applyDocumentEditPatch(input,patch):null;
}
const template='| 列1 | 列2 |\n| --- | --- |\n| 内容 | 内容 |';
test('DOC05B1-01 insert table after selection, preserve original, BOM and local EOL',()=>{
 const r=edit('insert-table','abc\r\nnext',0,3);assert.ok(r);
 assert.equal(r.text,'abc\r\n\r\n'+template.replaceAll('\n','\r\n')+'\r\n\r\nnext');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'列1');assert.equal(r.selection.direction,'forward');
 assert.equal(edit('insert-table','',0)?.text,template);
 assert.equal(edit('insert-table','\uFEFF',0)?.text,'\uFEFF'+template);
 const b=parseMarkdown(r.text)[1];assert.equal(b.kind,'table');if(b.kind==='table'){assert.equal(b.head.length,2);assert.equal(b.body.length,1);}
});
test('DOC05B1-02 append row after selected rectangular table with exact raw separators',()=>{
 const text='before\n| A | B |\r\n| --- | --- |\n|  x | y  |\r\nafter';
 const r=edit('table-add-row',text,text.indexOf('x'));assert.ok(r);
 assert.equal(r.text,'before\n| A | B |\r\n| --- | --- |\n|  x | y  |\r\n| 内容 |  |\r\nafter');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'内容');
 const b=parseMarkdown(r.text)[1];assert.equal(b.kind,'table');if(b.kind==='table'){assert.equal(b.body.length,2);assert.equal(b.body[1].length,2);}
});
test('DOC05B1-03 append column retains original cell text and each line EOL',()=>{
 const text='| A | B |  \r\n| --- | --- |\n|  x | y  |',r=edit('table-add-column',text,2);assert.ok(r);
 assert.equal(r.text,'| A | B | 新列 |  \r\n| --- | --- | --- |\n|  x | y  |  |');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'新列');
 const b=parseMarkdown(r.text)[0];assert.equal(b.kind,'table');if(b.kind==='table'){assert.equal(b.head.length,3);assert.equal(b.body[0].length,3);}
});
test('DOC05B1-04 malformed, fenced, legacy CR and ambiguous table edits denied',()=>{
 const fence=String.fromCharCode(96).repeat(3);
 for(const text of ['| A |\n| --- | --- |','| A |\n| :---: |','| A |\n| --- |\n| |','| A |\n| --- |\n| x\\|y |','| A |\r| --- |','| A\n| --- |']){
  for(const id of ['table-add-row','table-add-column'])assert.equal(edit(id,text,2),null,text);
 }
 for(const id of ['table-add-row','table-add-column','insert-table'])assert.equal(edit(id,fence+'\n'+template+'\n'+fence,5),null);
 assert.equal(edit('insert-table',template,2),null);
 assert.equal(edit('table-add-row','plain',2),null);
});
test('DOC05B1-05 bounded row/column dimensions and no cross-table selection',()=>{
 const cols=20,line='|'+Array.from({length:cols},()=> ' x ').join('|')+'|',sep='|'+Array.from({length:cols},()=> ' --- ').join('|')+'|';
 assert.equal(edit('table-add-column',line+'\n'+sep,2),null);
 const long='| A |\n| --- |\n'+Array.from({length:98},()=> '| a |').join('\n');
 assert.equal(edit('table-add-row',long,2),null);
 assert.equal(edit('table-add-row',template+'\n\n'+template,2,template.length+4),null);
});
