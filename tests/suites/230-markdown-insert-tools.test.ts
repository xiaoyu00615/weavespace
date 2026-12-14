import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {parseInline,parseMarkdown,safeHref} from '../../packages/markdown/index.ts';
import {markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
const tick=String.fromCharCode(96),fence=tick.repeat(3);
function edit(id:string,text:string,start=0,end=text.length){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[id](input);return patch?applyDocumentEditPatch(input,patch):null;
}
test('DOC04C-01 inline code wraps and toggles exact supported token, preserves CRLF and selection',()=>{
 const r=edit('inline-code','abc\r\nnext',0,3);assert.ok(r);
 assert.equal(r.text,tick+'abc'+tick+'\r\nnext');
 assert.deepEqual(r.selection,{start:1,end:4,direction:'backward'});
 assert.deepEqual(parseInline(r.text.split('\r\n')[0]),[{kind:'code',value:'abc'}]);
 assert.equal(edit('inline-code',r.text,1,4)?.text,'abc\r\nnext');
 assert.equal(edit('inline-code','',0,0)?.text,tick+'代码'+tick);
 assert.equal(edit('inline-code','\uFEFF😀',0,3)?.text,'\uFEFF'+tick+'😀'+tick);
});
test('DOC04C-02 link selects a safe editable URL placeholder, not a network action',()=>{
 const r=edit('link','abc\r\nnext',0,3);assert.ok(r);
 assert.equal(r.text,'[abc](https://example.com)\r\nnext');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'https://example.com');
 assert.equal(r.selection.direction,'forward');
 const node=parseInline(r.text.split('\r\n')[0])[0];assert.equal(node.kind,'link');
 if(node.kind==='link')assert.equal(node.href,'https://example.com');
 assert.equal(safeHref('javascript:alert(1)'),null);
 assert.equal(edit('link','',0,0)?.text,'[链接文字](https://example.com)');
});
test('DOC04C-03 reject nested code/links, fenced content, table rows, unsupported bare CR',()=>{
 for(const id of ['inline-code','link']){
  for(const [text,start,end] of [['**abc**',2,5],['[abc](https://example.com)',1,4],[fence+'\nabc\n'+fence,4,7],['| abc |',2,5],['a\rb',0,1],['abc\nxyz',0,7]] as const)assert.equal(edit(id,text,start,end),null,id+' '+text);
 }
 assert.equal(edit('link','!abc',1,4),null);
});
test('DOC04C-04 code block wraps selected whole lines and preserves all existing separators',()=>{
 const text='before\r\nabc\nxyz\r\nafter',r=edit('code-block',text,8,15);assert.ok(r);
 assert.equal(r.text,'before\r\n'+fence+'\nabc\nxyz\n'+fence+'\r\nafter');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'abc\nxyz');
 const ast=parseMarkdown(r.text);assert.deepEqual(ast[1],{kind:'code',text:'abc\nxyz'});
 assert.equal(edit('code-block','abc\r\nnext',1,1)?.text,'abc\r\n'+fence+'\r\n代码\r\n'+fence+'\r\nnext');
 assert.equal(edit('code-block','',0,0)?.text,fence+'\n代码\n'+fence);
 assert.equal(edit('code-block','\uFEFFabc',0,4)?.text,'\uFEFF'+fence+'\nabc\n'+fence);
});
test('DOC04C-05 divider never replaces selected text, keeps local EOL and parser block',()=>{
 const r=edit('divider','abc\r\nnext',1,2);assert.ok(r);
 assert.equal(r.text,'abc\r\n---\r\nnext');
 assert.deepEqual(r.selection,{start:1,end:2,direction:'backward'});
 assert.equal(parseMarkdown(r.text)[1]?.kind,'hr');
 assert.equal(edit('divider','abc',1,1)?.text,'abc\n---');
 assert.equal(edit('divider','',0,0)?.text,'---');
 for(const id of ['code-block','divider'])for(const text of [fence+'\na\n'+fence,'| a |','a\rb'])assert.equal(edit(id,text),null);
});
