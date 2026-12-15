import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DocumentToolsCapability,DocumentToolsContext} from '../../packages/contracts/document-tools.ts';
import {parseDocumentTools,collectDocumentTools} from '../../packages/document-tools/registry.ts';
import {projectDocumentTools} from '../../packages/document-tools/presentation.ts';
import {searchDocumentHelp,resolveDocumentHelpAction,type ToolHelpItem} from '../../packages/document-tools/help.ts';
import {markdownTools} from '../../plugins/markdown/tools/index.ts';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import {createHelpSelectionGuard,type HelpSelectionSnapshot} from '../../apps/shell/src/document-tools/help-selection-guard.ts';
const expectedIds:readonly string[]=["heading","quote","list","bold","link","heading-2","heading-3","heading-4","heading-5","heading-6","paragraph","ordered","italic","strike","inline-code","code-block","divider","insert-image","task-list","task-check","insert-table","table-add-row","table-add-column","table-delete-row","table-delete-column","table-format"];
const headingIds:readonly string[]=["heading","heading-2","heading-3","heading-4","heading-5","heading-6"];
const context:DocumentToolsContext={extension:'.md',kind:'text',mode:'editor',writable:true};
test('DOC06A-01 real Markdown offline help is validated and retained in read-only/preview',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown']);assert.ok(bundle);
 for(const c of [context,{...context,writable:false},{...context,mode:'preview' as const,writable:false}]){
  const help:readonly ToolHelpItem[]|undefined=projectDocumentTools([{owner:'weavespace.markdown',bundle}],c).help;assert.ok(help);
  assert.equal(help.length,26);assert.ok(Object.isFrozen(help)&&Object.isFrozen(help[0]));
  assert.deepEqual(help.map(i=>i.entry.id),expectedIds);
  assert.equal(help[0].key,'weavespace.markdown:heading');
 }
 const fallback=projectDocumentTools([],context).help!;
 assert.equal(fallback.length,1);assert.equal(fallback[0].owner,'weavespace.core');
 assert.match(fallback[0].entry.body,/\.md/);
});
test('DOC09D unknown-format help describes toolbar capability without claiming the file is read-only',()=>{
 const fallback=projectDocumentTools([],{...context,extension:'.unknown',kind:'binary',writable:false}).help!;
 assert.equal(fallback.length,1);
 assert.equal(fallback[0].entry.title,'格式工具说明');
 assert.match(fallback[0].entry.body,/此工具栏不提供格式编辑命令/);
 assert.match(fallback[0].entry.body,/主编辑器/);
 assert.match(fallback[0].entry.body,/权限状态/);
 assert.doesNotMatch(fallback[0].entry.body,/只读资源|只读文件|只读查看/);
 assert.match(fallback[0].entry.example??'',/无专属格式工具/);
});
test('DOC06A-02 offline literal search includes title, body, example, symbols and Unicode',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown'])!;
 const help=projectDocumentTools([{owner:'weavespace.markdown',bundle}],context).help!;
 for(const query of ['#','标题 #'])assert.deepEqual(searchDocumentHelp(help,query).map(x=>x.entry.id),headingIds,query);
 for(const [query,id] of [['>','quote'],['Ctrl+B','bold'],['参考资料','link'],['平铺','list'],['Ctrl+I','italic'],['16 MiB','insert-image'],['UTF-16','table-format'],['删除空列','table-delete-column']])assert.deepEqual(searchDocumentHelp(help,query).map(x=>x.entry.id),[id],query);
 assert.equal(searchDocumentHelp(help,'').length,help.length);
 assert.equal(searchDocumentHelp(help,'  \n ').length,help.length);
 assert.deepEqual(searchDocumentHelp(help,'[.*'),[]);
});
test('DOC06A-03 plain text help entries remain owner local, no callback or cross-owner edit admission',()=>{
 const raw:DocumentToolsCapability={apiVersion:1,extensions:['.md'],commands:[],help:[{id:'guide',title:'<script>',body:'<img src=x onerror=alert(1)>',example:'<b>literal</b>'}]};
 const bundle=parseDocumentTools(raw,['.md']);assert.ok(bundle);
 const model=projectDocumentTools([{owner:'fixture.a',bundle},{owner:'fixture.b',bundle}],context);
 assert.deepEqual(model.help?.map(x=>x.key),['fixture.a:guide','fixture.b:guide']);
 assert.equal(model.help?.[0].entry.body,raw.help?.[0].body);
 assert.deepEqual(model.menus,[]);assert.deepEqual(model.top,[]);
 assert.equal(parseDocumentTools({...raw,help:[{...raw.help![0],insertCommand:'fixture.b:edit'}]},['.md']),null);
});
test('DOC06A-04 active owner and extension lifecycle control help visibility',async()=>{
 const runtime=createPluginRuntime();
 const bundle:DocumentToolsCapability={apiVersion:1,extensions:['.md'],commands:[],help:[{id:'guide',title:'Title',body:'Local help'}]};
 assert.equal(runtime.register({id:'fixture.help',version:'0.1.0',apiVersion:'0.1',fileExtensions:['.md'],provides:['document.tools'],requires:[],requestedPermissions:['workspace.ui'],activationEvents:[],entrypoints:{client:'./client.ts'}},{capabilities:{'document.tools':bundle}}).ok,true);
 const get=(c=context)=>projectDocumentTools(collectDocumentTools(runtime,c),c).help;
 assert.equal(get()?.[0].owner,'weavespace.core');
 await runtime.activate('fixture.help');assert.equal(get()?.[0].owner,'fixture.help');
 assert.equal(get({...context,extension:'.txt'})?.[0].owner,'weavespace.core');
 await runtime.deactivate('fixture.help');assert.equal(get()?.[0].owner,'weavespace.core');
});

test('DOC06B-01 all 26 edit commands have exactly one nonempty owner-local help example',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown']);assert.ok(bundle);
 const help:readonly ToolHelpItem[]=projectDocumentTools([{owner:'weavespace.markdown',bundle}],context).help??[];
 const commands=bundle.commands.filter(c=>c.kind==='edit').map(c=>c.id).sort();
 assert.equal(commands.length,26);
 assert.deepEqual(help.map(i=>i.entry.insertCommand).sort(),commands);
 assert.ok(help.every(i=>i.entry.example?.trim()&&i.entry.body.trim()));
});
test('DOC06B-02 safety limits are disclosed in the matching local help entries',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown'])!;
 const help:readonly ToolHelpItem[]=projectDocumentTools([{owner:'weavespace.markdown',bundle}],context).help??[];
 const body=(id:string)=>help.find(i=>i.entry.id===id)?.entry.body??'';
 assert.match(body('insert-image'),/16 MiB/);assert.match(body('insert-image'),/不支持外部网址/);
 assert.match(body('table-delete-row'),/完整选中数据行/);assert.match(body('table-delete-column'),/必须为空/);
 assert.match(body('table-add-row'),/100/);assert.match(body('table-add-column'),/20/);
 assert.match(body('task-list'),/只读/);assert.match(body('code-block'),/不执行代码/);
});

test('DOC06C-01 help action uses fresh owner-local command, not example or forged descriptor',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown'])!;
 const contributions=[{owner:'weavespace.markdown',bundle}],items:readonly ToolHelpItem[]=projectDocumentTools(contributions,context).help??[];
 const bold=items.find(i=>i.entry.id==='bold')!;
 assert.equal(bold.action?.command.shortcut,'Ctrl+B');
 assert.equal(resolveDocumentHelpAction(contributions,context,bold)?.command.id,'bold');
 for(const c of [{...context,writable:false},{...context,mode:'preview' as const},{...context,kind:'binary' as const}])assert.equal(resolveDocumentHelpAction(contributions,c,bold),null);
 assert.equal(resolveDocumentHelpAction([],context,bold),null);
 assert.equal(resolveDocumentHelpAction(contributions,context,{...bold,owner:'other'}),null);
 assert.equal(resolveDocumentHelpAction(contributions,context,{...bold,entry:{...bold.entry,insertCommand:'italic'}}),null);
 assert.equal(resolveDocumentHelpAction(contributions,context,{...bold,entry:{...bold.entry,example:'replacement'}}),null);
 assert.equal(resolveDocumentHelpAction(contributions,context,{...bold,action:{...bold.action!,command:{...bold.action!.command,id:'italic'}}})?.command.id,'bold');
});
test('DOC06C-02 one-use help selection guard denies observed ABA, changed editor and stale selection',async()=>{
 const {createHelpSelectionGuard}=await import('../../apps/shell/src/document-tools/help-selection-guard.ts');
 const initial={identity:'doc/view',editor:{},text:'abc',revision:0,selection:{start:0,end:3,direction:'backward' as const}};
 let current:typeof initial|null=initial;
 const listeners=new Set<()=>void>(),subscribe=(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};};
 const make=()=>createHelpSelectionGuard(()=>current,subscribe);
 for(const changed of [{...initial,text:'xyz'},{...initial,identity:'other'},{...initial,editor:{}},{...initial,revision:1},{...initial,selection:{...initial.selection,end:2}},null]){
  current=initial;const guard=make();assert.equal(guard.check(),true);
  current=changed;for(const fn of listeners)fn();current=initial;
  assert.equal(guard.consume(),false);guard.dispose();assert.equal(listeners.size,0);
 }
 const one=make();assert.equal(one.consume(),true);assert.equal(one.consume(),false);one.dispose();
 const invalid=make();invalid.invalidate();assert.equal(invalid.check(),false);invalid.dispose();
});

test('DOC08A3-03 composition epoch permanently invalidates existing help selection even if text and range match',async()=>{
 const {createHelpSelectionGuard}=await import('../../apps/shell/src/document-tools/help-selection-guard.ts');
 const initial={identity:'doc/view',editor:{},text:'abc',revision:0,compositionEpoch:0,selection:{start:0,end:3,direction:'backward' as const}};
 let current=initial;
 const guard=createHelpSelectionGuard(()=>current,()=>()=>{});
 assert.equal(guard.check(),true);current={...initial,compositionEpoch:1};assert.equal(guard.consume(),false);guard.dispose();
});
test('DOC08A3-04 pointerdown during composition denies eventual click after compositionend',async()=>{
 const {createCompositionPointerGuard}=await import('../../apps/shell/src/document-tools/composition-pointer-guard.ts');
 const guard=createCompositionPointerGuard(),button={},other={};
 assert.equal(guard.pointerDown(button,true),true);assert.equal(guard.click(button,false),true);
 assert.equal(guard.pointerDown(button,false),false);assert.equal(guard.click(button,false),false);
 assert.equal(guard.click(button,true),true);
 guard.pointerDown(button,true);assert.equal(guard.pointerDown(other,false),false);assert.equal(guard.click(other,false),false);
 guard.pointerDown(button,true);guard.clear();assert.equal(guard.click(button,false),false);
});


test('DOC06C-03 help affordance remains available while modal focus makes the editor unreadable, then revalidates on apply',()=>{
 const snapshot:HelpSelectionSnapshot={identity:'doc:tab',editor:{},text:'abc',revision:1,compositionEpoch:0,selection:{start:0,end:2,direction:'forward'}};
 let readable=true,notify:()=>void=()=>{};
 const subscribe=(listener:()=>void)=>{notify=listener;return ()=>{notify=()=>{};};};
 const guard=createHelpSelectionGuard(()=>readable?snapshot:null,subscribe);
 assert.equal(guard.isValid(),true);
 readable=false;
 assert.equal(guard.isValid(),true,'modal focus alone does not invalidate cached ticket');
 readable=true;
 assert.equal(guard.check(),true,'apply rechecks after modal closes');
 assert.equal(guard.consume(),true);
 assert.equal(guard.isValid(),false);
 guard.dispose();
 assert.equal(guard.consume(),false);
 const second=createHelpSelectionGuard(()=>readable?snapshot:null,subscribe);
 readable=false;notify();
 assert.equal(second.isValid(),false,'observed workspace changes still invalidate');
 second.dispose();
});

 test('DOC09E fallback help never promises editing or saving when text context is not writable',()=>{
  for(const c of [{...context,writable:false},{...context,writable:false,mode:'preview' as const}]){
   const item=projectDocumentTools([],c).help![0];
   assert.match(item.entry.body,/权限/);
   assert.doesNotMatch(item.entry.body,/你仍可在源码编辑区直接编辑|切换至源码模式后可直接编辑/);
   assert.doesNotMatch(item.entry.example??'',/使用 Ctrl\+S 保存/);
   assert.equal(item.action,undefined);
  }
  const writable=projectDocumentTools([],context).help![0];
  assert.match(writable.entry.example??'',/Ctrl\+S/);
 });
