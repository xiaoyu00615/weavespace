import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {parseInline,parseMarkdown} from '../../packages/markdown/index.ts';
import {parseChatMarkdown} from '../../plugins/ai-chat/chat-markdown.ts';
import {markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
function edit(id:string,text:string,start=0,end=text.length){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[id](input);return patch?applyDocumentEditPatch(input,patch):null;
}
test('DOC05A-01 strike parser, exact toggle, EOL, BOM and selection',()=>{
 const result=edit('strike','abc\r\nxyz',0,3);assert.ok(result);
 assert.equal(result.text,'~~abc~~\r\nxyz');
 assert.deepEqual(result.selection,{start:2,end:5,direction:'backward'});
 assert.deepEqual(parseInline('~~abc~~'),[{kind:'strike',value:'abc'}]);
 assert.equal(edit('strike',result.text,2,5)?.text,'abc\r\nxyz');
 assert.equal(edit('strike','\uFEFF😀',0,3)?.text,'\uFEFF~~😀~~');
 assert.equal(edit('strike','',0,0)?.text,'~~文字~~');
});
test('DOC05A-02 protected tokens, parser precedence, previous command offsets after strike',()=>{
 const tick=String.fromCharCode(96);
 assert.deepEqual(parseInline(tick+'~~a~~'+tick),[{kind:'code',value:'~~a~~'}]);
 for(const id of ['strike','bold','italic','inline-code','link'])assert.equal(edit(id,'~~abc~~',3,4),null,id);
 assert.equal(edit('strike','**abc**',2,5),null);
 assert.equal(edit('strike','[abc](https://example.com)',1,4),null);
 assert.equal(edit('inline-code','~~a~~ b',6,7)?.text,'~~a~~ '+tick+'b'+tick);
 assert.equal(edit('bold','~~a~~ b',6,7)?.text,'~~a~~ **b**');
});
test('DOC05A-03 task AST keeps legacy list shape, checked and unchecked are distinct',()=>{
 assert.deepEqual(parseMarkdown('- a\n- b'),[{kind:'list',ordered:false,items:[[{kind:'text',value:'a'}],[{kind:'text',value:'b'}]]}]);
 const b=parseMarkdown('- [ ] a\n* [X] b\n- normal')[0];
 assert.equal(b.kind,'list');if(b.kind!=='list')return;
 assert.deepEqual(b.taskStates,[false,true,null]);
 assert.deepEqual(b.items,[[{kind:'text',value:'a'}],[{kind:'text',value:'b'}],[{kind:'text',value:'normal'}]]);
});
test('DOC05A-04 task conversion and check preserve mixed EOL and indentation',()=>{
 const text='  a\r\n- b\n\nc',r=edit('task-list',text);assert.ok(r);
 assert.equal(r.text,'  - [ ] a\r\n- [ ] b\n\n- [ ] c');
 assert.equal(edit('task-check',r.text)?.text,'  - [x] a\r\n- [x] b\n\n- [x] c');
 assert.equal(edit('task-check','- [x] a\n* [X] b')?.text,'- [ ] a\n* [ ] b');
 assert.equal(edit('task-list',r.text)?.text,'  - a\r\n- b\n\n- c');
 assert.equal(edit('task-list','',0,0)?.text,'- [ ] 任务');
 assert.equal(edit('task-list','\uFEFF😀',0,3)?.text,'\uFEFF- [ ] 😀');
});
test('DOC05A-05 task edit boundaries, protection and AI sanitization',()=>{
 const r=edit('task-list','- abc\nnext',2,5);assert.ok(r);
 assert.equal(r.text,'- [ ] abc\nnext');assert.deepEqual(r.selection,{start:6,end:9,direction:'backward'});
 const fence=String.fromCharCode(96).repeat(3);
 for(const t of ['# heading','> quote','1. ordered','---','| a |',fence+'\na\n'+fence,'a\rb'])assert.equal(edit('task-list',t),null);
 assert.equal(edit('task-check','- [ ] a\n- b'),null);
 for(const id of ['heading-1','paragraph','quote','unordered','ordered'])assert.equal(edit(id,'- [x] a'),null);
 const b=parseChatMarkdown('- [x] ~~done~~ [bad](javascript:alert)')[0];
 assert.equal(b.kind,'list');if(b.kind!=='list')return;
 assert.deepEqual(b.taskStates,[true]);assert.deepEqual(b.items[0],[{kind:'strike',value:'done'},{kind:'text',value:' '},{kind:'text',value:'[bad](javascript:alert)'}]);
});
