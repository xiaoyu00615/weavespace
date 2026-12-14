import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseDocumentTools} from '../../packages/document-tools/registry.ts';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {parseInline} from '../../packages/markdown/index.ts';
import {markdownTools,markdownEditCommands} from '../../plugins/markdown/tools/index.ts';
import {projectDocumentTools} from '../../packages/document-tools/presentation.ts';
import {resolveFormatShortcut} from '../../apps/shell/src/document-tools/format-shortcut.ts';
import type {DocumentShortcutEvent} from '../../packages/document-tools/shortcut-policy.ts';
const edit=(name:'bold'|'italic',text:string,start:number,end=start)=>{
 const input=prepareEditInput(text,{start,end,direction:'backward'});assert.ok(input);
 const patch=markdownEditCommands.handlers[name](input);return patch?applyDocumentEditPatch(input,patch):null;
};
test('DOC04A-01 actual Markdown descriptor and handlers agree, scoped to both extensions',()=>{
 assert.ok(parseDocumentTools(markdownTools,['.md','.markdown']));
 assert.deepEqual(markdownTools.commands.map(c=>c.id),Object.keys(markdownEditCommands.handlers));
});
test('DOC04A-02 bold and italic selection/toggle restore exact raw text',()=>{
 for(const [id,mark,kind] of [['bold','**','strong'],['italic','*','em']] as const){
  const result=edit(id,'abc\r\nxyz',0,3);assert.ok(result);
  assert.equal(result.text,mark+'abc'+mark+'\r\nxyz');
  assert.deepEqual(result.selection,{start:mark.length,end:3+mark.length,direction:'backward'});
  assert.deepEqual(parseInline(mark+'abc'+mark),[{kind,value:'abc'}]);
  assert.equal(edit(id,result.text,result.selection.start,result.selection.end)?.text,'abc\r\nxyz');
  assert.equal(edit(id,result.text,0,3+mark.length*2)?.text,'abc\r\nxyz');
 }
});
test('DOC04A-03 collapsed placeholder, BOM, surrounding whitespace and emoji',()=>{
 assert.equal(edit('bold','',0)?.text,'**文字**');
 assert.equal(edit('bold','\uFEFF😀',0,3)?.text,'\uFEFF**😀**');
 assert.equal(edit('italic','  abc  ',0,7)?.text,'  *abc*  ');
 for(const text of ['a\nb','a*b','  ','[link]','a'+String.fromCharCode(96)+'b'])assert.equal(edit('bold',text,0,text.length),null);
});
test('DOC04A-04 fenced code and unsupported nested emphasis decline without edit',()=>{
 const fence=String.fromCharCode(96,96,96),text=fence+'\nabc\n'+fence;
 assert.equal(edit('bold',text,4,7),null);
 assert.equal(edit('italic','**abc**',2,5),null);
});
const ctx={editorTarget:true,modalOpen:false,composing:false,cancelable:true};
const key=(extra:Partial<DocumentShortcutEvent>={}):DocumentShortcutEvent=>({key:'b',ctrlKey:true,metaKey:false,altKey:false,shiftKey:false,defaultPrevented:false,isComposing:false,keyCode:66,repeat:false,altGraph:false,...extra});
const model=projectDocumentTools([{owner:'weavespace.markdown',bundle:markdownTools}],{extension:'.md',kind:'text',mode:'editor',writable:true});
const items=model.top.flatMap(g=>g.items);
test('DOC03B2-01 audited format shortcut same owner and Meta alias; reserved keys untouched',()=>{
 assert.equal(resolveFormatShortcut(key(),items,()=>true,ctx)?.command.id,'bold');
 assert.equal(resolveFormatShortcut(key({key:'i',ctrlKey:false,metaKey:true}),items,()=>true,ctx)?.command.id,'italic');
 for(const k of ['s','z','y','c','v','x','a','f'])assert.equal(resolveFormatShortcut(key({key:k}),items,()=>true,ctx),null);
});
test('DOC03B2-02 no format dispatch for conflict, unavailable, modal, IME or repeated key',()=>{
 assert.equal(resolveFormatShortcut(key(),[...items,{...items[0],key:'other:bold',eligible:false}],()=>true,ctx),null);
 assert.equal(resolveFormatShortcut(key(),items,()=>false,ctx),null);
 for(const c of [{cancelable:false},{modalOpen:true},{composing:true},{editorTarget:false}])assert.equal(resolveFormatShortcut(key(),items,()=>true,{...ctx,...c}),null);
 for(const e of [{repeat:true},{isComposing:true},{altGraph:true},{defaultPrevented:true}])assert.equal(resolveFormatShortcut(key(e),items,()=>true,ctx),null);
});
