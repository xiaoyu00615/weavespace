import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';
import {DOCUMENT_TOOLS_CAPABILITY as CAP,parseDocumentTools,collectDocumentTools,isDocumentToolAvailable,documentToolKey,type DocumentToolsContext,type DocumentToolsCapability} from '../../packages/document-tools/index.ts';
const context:DocumentToolsContext={extension:'.md',kind:'text',mode:'editor',writable:true};
const fixture=():DocumentToolsCapability=>({apiVersion:1,extensions:['.md'],commands:[{id:'bold',label:'加粗',kind:'edit',modes:['editor'],icon:'bold',shortcut:'Ctrl+B'},{id:'guide',label:'帮助',kind:'help',modes:['editor','preview']}],menus:[{id:'format',label:'格式',order:10,groups:[['bold'],['guide']]}],toolbars:[{id:'format',label:'格式',order:10,placement:'top',commands:['bold','guide']},{id:'rail',label:'工具',order:0,placement:'left',commands:['bold']}],help:[{id:'bold',title:'加粗',body:'用双星号包围选区',example:'**文字**',insertCommand:'bold'}]});
const manifest=(id:string,ext:string[],provides=[CAP]):PluginManifest=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:ext,provides,requires:[],requestedPermissions:['workspace.ui'],activationEvents:[],entrypoints:{client:'./client.ts'}});
async function add(runtime:ReturnType<typeof createPluginRuntime>,owner:string,ext:string[],bundle:unknown,provides=[CAP],activate=true){
 assert.equal(runtime.register(manifest(owner,ext,provides),{capabilities:{[CAP]:bundle}}).ok,true);
 if(activate)assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
}
test('DOC01-01 independently composed menu/toolbar/help references one local command, frozen copies',()=>{
 const raw=fixture(),parsed=parseDocumentTools(raw,['.md']);assert.ok(parsed);
 assert.deepEqual(parsed,raw);assert.notEqual(parsed,raw);assert.notEqual(parsed.commands,raw.commands);
 assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.commands)&&Object.isFrozen(parsed.menus?.[0].groups[0]));
 (raw.commands[0] as {label:string}).label='changed';assert.equal(parsed.commands[0].label,'加粗');
 assert.equal(documentToolKey('fixture.md','bold'),'fixture.md:bold');
});
test('DOC01-02 reject malformed versions, scope, dangling/foreign ids, duplicate ids, edit preview and invalid shortcut',()=>{
 const a=fixture(),c=a.commands[0];
 const bad=[{...a,apiVersion:2},{...a,extensions:['.json']},{...a,commands:[c,c]},{...a,commands:[{...c,modes:['preview']}]},{...a,commands:[{...c,shortcut:'Ctrl+Ctrl+B'}]},{...a,menus:[{...a.menus![0],groups:[['fixture.other:bold']]}]},{...a,menus:[{...a.menus![0],groups:[['bold'],['bold']]}]},{...a,toolbars:[{...a.toolbars![0],commands:['missing']}]},{...a,help:[{...a.help![0],insertCommand:'guide'}]},{...a,commands:Array(129).fill(c)},{...a,commands:[{...c,run(){throw Error('must not execute');}}]}];
 for(const b of bad)assert.equal(parseDocumentTools(b,['.md']),null);
});
test('DOC01-03 reject getter, foreign prototype and sparse/accessor arrays without executing getter',()=>{
 let reads=0;const a=fixture(),getter={...a,get commands(){reads++;return a.commands;}};
 const array=Array.from(a.commands);Object.defineProperty(array,'0',{enumerable:true,get(){reads++;return a.commands[0];}});
 for(const b of [getter,{...a,commands:array},{...a,commands:new Array(2)},Object.assign(Object.create({extra:true}),a),{...a,[Symbol('extra')]:1}])assert.equal(parseDocumentTools(b,['.md']),null);
 assert.equal(reads,0);
});
test('DOC01-04 real runtime exact extension, separate same-name commands, lifecycle withdrawal',async()=>{
 const r=createPluginRuntime();
 await add(r,'fixture.z',['.md'],fixture());await add(r,'fixture.a',['.md'],fixture());await add(r,'fixture.json',['.json'],{...fixture(),extensions:['.json']});
 assert.deepEqual(collectDocumentTools(r,context).map(x=>x.owner),['fixture.a','fixture.z']);
 assert.equal(collectDocumentTools(r,{...context,extension:'.json'})[0].owner,'fixture.json');
 await r.deactivate('fixture.a');assert.deepEqual(collectDocumentTools(r,context).map(x=>x.owner),['fixture.z']);
 await r.activate('fixture.a');assert.deepEqual(collectDocumentTools(r,context).map(x=>x.owner),['fixture.a','fixture.z']);
});
test('DOC01-05 explicit text fallback only, never binary, invalid exact declaration does not borrow tools',async()=>{
 const r=createPluginRuntime();await add(r,'fixture.plain',['.txt'],{...fixture(),extensions:['.txt'],textFallback:true});
 const unknown={...context,extension:'.unknown'};
 assert.deepEqual(collectDocumentTools(r,unknown),[]);
 assert.equal(collectDocumentTools(r,unknown,'fixture.plain')[0].owner,'fixture.plain');
 assert.deepEqual(collectDocumentTools(r,{...unknown,kind:'binary'},'fixture.plain'),[]);
 assert.deepEqual(collectDocumentTools(r,unknown,'fixture.other'),[]);
 await add(r,'fixture.bad',['.md'],{...fixture(),apiVersion:99});
 assert.deepEqual(collectDocumentTools(r,context,'fixture.plain'),[]);
 await r.deactivate('fixture.bad');assert.equal(collectDocumentTools(r,context,'fixture.plain')[0].owner,'fixture.plain');
});
test('DOC01-06 undeclared, inactive and resolver substitution cannot contribute',async()=>{
 const r=createPluginRuntime();await add(r,'fixture.hidden',['.md'],fixture(),['file.viewer']);await add(r,'fixture.inactive',['.md'],fixture(),[CAP],false);await add(r,'fixture.valid',['.md'],fixture());
 const actual=collectDocumentTools(r,context);assert.deepEqual(actual.map(x=>x.owner),['fixture.valid']);
 const fake={providersOf:()=>[{...r.status('fixture.valid')!,pluginId:'fixture.missing'}],resolveCapability:r.resolveCapability};
 assert.deepEqual(collectDocumentTools(fake,context),[]);
});
test('DOC01-07 read-only and preview/binary contexts disable edit but not help; no execution',()=>{
 const [edit,help]=fixture().commands;
 assert.equal(isDocumentToolAvailable(edit,context),true);
 for(const c of [{...context,writable:false},{...context,mode:'preview' as const},{...context,kind:'binary' as const}]){assert.equal(isDocumentToolAvailable(edit,c),false);assert.equal(isDocumentToolAvailable(help,c),true);}
});
