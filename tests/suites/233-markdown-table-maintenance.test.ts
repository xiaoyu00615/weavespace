import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {parseMarkdown} from '../../packages/markdown/index.ts';
import {markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
function edit(id:string,text:string,start=0,end=start){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[id](input);return patch?applyDocumentEditPatch(input,patch):null;
}
const base='| A | B |\r\n| --- | --- |\n| x |  |\r\n| y |  |';
test('DOC05B2-01 whole row explicit deletion, never a partial selection or header',()=>{
 const start=base.indexOf('| x'),end=start+'| x |  |'.length;
 assert.equal(edit('table-delete-row',base,start+2),null);
 assert.equal(edit('table-delete-row',base,start+1,end),null);
 assert.equal(edit('table-delete-row',base,0,9),null);
 assert.equal(edit('table-delete-row',base,start,end)?.text,'| A | B |\r\n| --- | --- |\n| y |  |');
 const last=base.indexOf('| y');
 assert.equal(edit('table-delete-row',base,last,base.length)?.text,base.slice(0,last-2));
 const one='| A |\n| --- |\n| x |';assert.equal(edit('table-delete-row',one,one.indexOf('| x'),one.length)?.text,'| A |\n| --- |');
});
test('DOC05B2-02 exact header selection removes only an empty column, keeps EOL',()=>{
 const start=base.indexOf('B'),r=edit('table-delete-column',base,start,start+1);assert.ok(r);
 assert.equal(r.text,'| A |\r\n| --- |\n| x |\r\n| y |');
 assert.equal(edit('table-delete-column',base,2,3),null,'nonempty column cannot be deleted');
 assert.equal(edit('table-delete-column',base,start),null,'caret alone not enough');
 assert.equal(edit('table-delete-column',base,base.indexOf('x'),base.indexOf('x')+1),null);
 assert.equal(edit('table-delete-column','| A |\n| --- |\n| x |',2,3),null);
});
test('DOC05B2-03 alignment preserves AST, every original EOL, BOM, and selected content',()=>{
 const text='\uFEFF  |A| longer |  \r\n|---|---|\n| x |😀|';
 const start=text.indexOf('longer'),r=edit('table-format',text,start,start+6);assert.ok(r);
 assert.equal(r.text,'\uFEFF  | A   | longer |  \r\n| --- | ------ |\n| x   | 😀     |');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'longer');assert.equal(r.selection.direction,'backward');
 assert.deepEqual(parseMarkdown(r.text),parseMarkdown(text));
 assert.deepEqual(edit('table-format',r.text,r.selection.start,r.selection.end),r);
});
test('DOC05B2-04 refuse malformed, protected, cross-cell and ambiguous deletion',()=>{
 const fence=String.fromCharCode(96).repeat(3);
 for(const id of ['table-format','table-delete-row','table-delete-column']){
  for(const text of ['| A |\n| --- | --- |','| A | B |\n| :--- | --- |',fence+'\n'+base+'\n'+fence,'| A |\r| --- |'])assert.equal(edit(id,text,2,3),null);
 }
 assert.equal(edit('table-format',base,2,7),null);
 assert.equal(edit('table-delete-column','| A | B |\n| --- | --- |\n|  | y |',6,7),null);
});
