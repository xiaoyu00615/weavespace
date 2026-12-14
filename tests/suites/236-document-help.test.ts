import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DocumentToolsCapability,DocumentToolsContext} from '../../packages/contracts/document-tools.ts';
import {parseDocumentTools,collectDocumentTools} from '../../packages/document-tools/registry.ts';
import {projectDocumentTools} from '../../packages/document-tools/presentation.ts';
import {searchDocumentHelp} from '../../packages/document-tools/help.ts';
import {markdownTools} from '../../plugins/markdown/tools/index.ts';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
const context:DocumentToolsContext={extension:'.md',kind:'text',mode:'editor',writable:true};
test('DOC06A-01 real Markdown offline help is validated and retained in read-only/preview',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown']);assert.ok(bundle);
 for(const c of [context,{...context,writable:false},{...context,mode:'preview' as const,writable:false}]){
  const help=projectDocumentTools([{owner:'weavespace.markdown',bundle}],c).help;assert.ok(help);
  assert.equal(help.length,5);assert.ok(Object.isFrozen(help)&&Object.isFrozen(help[0]));
  assert.deepEqual(help.map(i=>i.entry.id),['heading','quote','list','bold','link']);
  assert.equal(help[0].key,'weavespace.markdown:heading');
 }
 assert.equal(projectDocumentTools([],context).help,undefined);
});
test('DOC06A-02 offline literal search includes title, body, example, symbols and Unicode',()=>{
 const bundle=parseDocumentTools(markdownTools,['.md','.markdown'])!;
 const help=projectDocumentTools([{owner:'weavespace.markdown',bundle}],context).help!;
 for(const [query,id] of [['#','heading'],['>','quote'],['Ctrl+B','bold'],['参考资料','link'],['平铺','list'],['标题 #','heading']])assert.deepEqual(searchDocumentHelp(help,query).map(x=>x.entry.id),[id],query);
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
 assert.equal(get(),undefined);
 await runtime.activate('fixture.help');assert.equal(get()?.length,1);
 assert.equal(get({...context,extension:'.txt'}),undefined);
 await runtime.deactivate('fixture.help');assert.equal(get(),undefined);
});
