import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {parseDocumentTools,collectDocumentTools} from '../../packages/document-tools/registry.ts';
import {projectDocumentTools} from '../../packages/document-tools/presentation.ts';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import {plaintextTools,plaintextEditCommands} from '../../plugins/plaintext/tools/index.ts';
import type {DocumentToolsContext} from '../../packages/contracts/document-tools.ts';
import {readFile} from 'node:fs/promises';
import {TRUSTED_DOCUMENT_EDIT_OWNERS} from '../../apps/shell/src/document-tools/trusted-edit-owners.ts';
function edit(id:string,text:string,start:number,end=start){
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const result=plaintextEditCommands.handlers[id](input);return result?applyDocumentEditPatch(input,result):null;
}
const context:DocumentToolsContext={extension:'.txt',kind:'text',mode:'editor',writable:true};
test('DOC07A-01 exact TXT scope, handler order and owner-local help',async()=>{
 const manifest=JSON.parse(await readFile('plugins/plaintext/manifest.json','utf8'));
 const bundle=parseDocumentTools(plaintextTools,manifest.fileExtensions);assert.ok(bundle);
 assert.deepEqual(bundle.extensions,['.txt']);assert.deepEqual(bundle.commands.map(c=>c.id),Object.keys(plaintextEditCommands.handlers));
 assert.equal(bundle.help?.length,5);assert.ok(TRUSTED_DOCUMENT_EDIT_OWNERS.has(manifest.id));
 const runtime=createPluginRuntime();
 assert.equal(runtime.register(manifest,{capabilities:{'file.viewer':{apiVersion:'1',extensions:manifest.fileExtensions,render:()=>null},'document.tools':plaintextTools,'document.edit-commands':plaintextEditCommands}}).ok,true);
 // Actual module dependency declarations remain intact; register a dependency fixture.
 assert.equal(runtime.register({id:'weavespace.document',version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.ts'}},{capabilities:{}}).ok,true);
 await runtime.activate('weavespace.document');await runtime.activate(manifest.id);
 assert.equal(collectDocumentTools(runtime,context).length,1);
 for(const extension of ['.md','.markdown','.json','.png'])assert.deepEqual(collectDocumentTools(runtime,{...context,extension}),[]);
 const preview=projectDocumentTools(collectDocumentTools(runtime,context),{...context,mode:'preview',writable:false});
 assert.ok(preview.help?.every(h=>h.action?.eligible===false));
 await runtime.deactivate(manifest.id);assert.deepEqual(collectDocumentTools(runtime,context),[]);
});
test('DOC07A-02 ASCII case only, exact selected text, BOM and Unicode',()=>{
 const s='\uFEFFab中é😀\r\nCd',r=edit('uppercase',s,0,s.length);assert.ok(r);
 assert.equal(r.text,'\uFEFFAB中é😀\r\nCD');assert.deepEqual(r.selection,{start:1,end:s.length,direction:'backward'});
 assert.equal(edit('lowercase',r.text,1,s.length)?.text,'\uFEFFab中é😀\r\ncd');
 assert.equal(edit('uppercase',s,2),null);
});
test('DOC07A-03 indent selected lines with exact mixed EOL and exclusive next line',()=>{
 const s='\uFEFFa\r\nb\rc\nz',end=s.indexOf('z'),r=edit('indent',s,1,end);assert.ok(r);
 assert.equal(r.text,'\uFEFF  a\r\n  b\r  c\nz');
 assert.equal(r.selection.end,r.text.indexOf('z'));
 assert.equal(edit('unindent',r.text,r.selection.start,r.selection.end)?.text,s);
 assert.equal(edit('indent','',0)?.text,'  ');
});
test('DOC07A-04 trim only selected lines and preserve blank rows, BOM, line endings',()=>{
 const s='\uFEFF  a  \r\n\tb\t\rc  \nlast  ',end=s.indexOf('c'),r=edit('trim-trailing',s,0,end);assert.ok(r);
 assert.equal(r.text,'\uFEFF  a\r\n\tb\rc  \nlast  ');
 assert.equal(r.selection.end,r.text.indexOf('c'));
 assert.equal(edit('trim-trailing','a \n b  ',5)?.text,'a \n b');
 assert.equal(edit('unindent','\t  a\r\n b',0,8)?.text,'  a\r\nb');
});
