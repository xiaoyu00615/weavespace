import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {parseInline,parseMarkdown} from '../../packages/markdown/index.ts';
import {localImageReference} from '../../packages/markdown/image-reference.ts';
import {parseChatMarkdown} from '../../plugins/ai-chat/chat-markdown.ts';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
function edit(id:string,text:string,start=0,end=start){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[id](input);return patch?applyDocumentEditPatch(input,patch):null;
}
test('DOC05C1-01 local raster reference syntax only, never URL or traversal normalization',()=>{
 for(const x of ['./images/a.png','a.JPG','素材/图.webp','a/b.jpeg'])assert.equal(localImageReference(x),x);
 for(const x of ['../a.png','a/../b.png','/a.png','//host/a.png','C:/a.png','a\\b.png','https://example.test/a.png','file:///a.png','data:image/png,x','blob:a.png','a%2fb.png','a.png?x','a.png#x','a.svg','a/./b.png','a//b.png','CON.png','a. /b.png','a\u0000.png','a b.png','a'.repeat(513)+'.png'])assert.equal(localImageReference(x),null,x);
});
test('DOC05C1-02 image syntax is a single inert token, ordinary link and code unchanged',()=>{
 const raw='![图](./images/a.png)';
 assert.deepEqual(parseInline(raw),[{kind:'image',value:raw,alt:'图',reference:'./images/a.png'}]);
 for(const target of ['https://example.test/a.png','/api/session-token','../a.png','javascript:alert','data:image/png,x','a.svg']){
  const value='![图]('+target+')';assert.deepEqual(parseInline(value),[{kind:'image',value,alt:'图',reference:null}]);
 }
 assert.deepEqual(parseInline('[图](https://example.test/a.png)'),[{kind:'link',label:'图',href:'https://example.test/a.png',raw:'[图](https://example.test/a.png)'}]);
 const tick=String.fromCharCode(96);assert.deepEqual(parseInline(tick+raw+tick),[{kind:'code',value:raw}]);
});
test('DOC05C1-03 insertion preserves selected label, BOM, EOL and selects path only',()=>{
 const r=edit('insert-image','abc\r\nxyz',0,3);assert.ok(r);
 assert.equal(r.text,'![abc](./images/image.png)\r\nxyz');
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'./images/image.png');assert.equal(r.selection.direction,'forward');
 assert.equal(edit('insert-image','',0)?.text,'![图片说明](./images/image.png)');
 assert.equal(edit('insert-image','\uFEFF😀',0,3)?.text,'\uFEFF![😀](./images/image.png)');
 assert.equal(parseMarkdown(r.text)[0].kind,'paragraph');
});
test('DOC05C1-04 protected image token cannot be partially rewritten by existing inline tools',()=>{
 const text='![abc](./images/a.png)';
 for(const id of ['bold','italic','strike','inline-code','link','insert-image'])assert.equal(edit(id,text,2,5),null,id);
 assert.equal(edit('insert-image','**abc**',2,5),null);
 assert.equal(edit('insert-image','| abc |',2,5),null);
 assert.equal(edit('insert-image','a\nb',0,3),null);
 assert.equal(edit('bold',text+' xyz',text.length+1,text.length+4)?.text,text+' **xyz**');
});
test('DOC05C1-05 AI images remain exact inert text, viewer has no resource load path',async()=>{
 for(const value of ['![图](./images/a.png)','![remote](https://example.test/a.png)','![x](/api/session-token)']){
  assert.deepEqual(parseChatMarkdown(value),[{kind:'paragraph',inlines:[{kind:'text',value}]}]);
 }
 const viewer=await readFile('plugins/markdown/viewer.tsx','utf8');
 assert.ok(viewer.includes('<RelatedImage'));
 const image=await readFile('plugins/markdown/related-image.tsx','utf8');
 assert.ok(image.includes('data-image-reference'));
 assert.doesNotMatch(image,/\bfetch\s*\(|\bsrc\s*=\s*\{node\./);
 assert.ok(image.includes('URL.revokeObjectURL(url)'));
 assert.doesNotMatch(viewer,/<img\b|\bfetch\s*\(|\bcreateObjectURL\s*\(|\bsrc\s*=/);
});
