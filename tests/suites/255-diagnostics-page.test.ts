import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {collectPrimaryPages,collectInstalledPrimaryPages,resolvePrimaryNavKey,persistableNavKey,renderPrimaryPageSafely,PRIMARY_PAGE_CAPABILITY as cap} from '../../apps/shell/src/capabilities/primary-pages.ts';
import {projectNavigationItems} from '../../apps/shell/src/navigation/navigation-model.ts';
import {listWorkbenchCommands,resolveWorkbenchAction} from '../../apps/shell/src/commands/workbench-commands.ts';
import {createPluginPreferenceStore,isPersistablePluginId,shouldActivatePlugin,PLUGIN_PREFERENCES_STORAGE_KEY,EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY} from '../../apps/shell/src/preferences/workbench-preferences.ts';

const owner='weavespace.diagnostics-page',key='plugin:'+owner+':diagnostics';
const descriptor:PrimaryPageDescriptor={id:'diagnostics',title:'诊断',position:'top',order:3,apiVersion:1};
const trusted=[{owner,descriptor}];
const manifest:PluginManifest={id:owner,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[cap],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.ts'}};
const scope={navKey:'projects' as const,navCollapsed:false,treeCollapsed:false,auxCollapsed:false};
const command='navigate.diagnostics';
function source(path:string){return readFileSync(new URL('../../'+path,import.meta.url),'utf8');}
async function fixture(){
 const runtime=createPluginRuntime();let renders=0;
 assert.equal(runtime.register(manifest,{capabilities:{[cap]:{...descriptor,render(){renders++;return 'diagnostic-fixture';}}}}).ok,true);
 assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
 return {runtime,active:()=>collectPrimaryPages(runtime,trusted),installed:()=>collectInstalledPrimaryPages(runtime,trusted),renders:()=>renders};
}

test('P05A-R01 real bundled manifest and thin client factory supply one exact trusted page without discovery rendering',async()=>{
 const url=new URL('../../plugins/diagnostics-page/manifest.json',import.meta.url);
 assert.ok(existsSync(url),'diagnostics page manifest is absent');
 const actual=JSON.parse(readFileSync(url,'utf8')) as PluginManifest;
 assert.equal(actual.id,owner);assert.deepEqual(actual.provides,[cap]);
 assert.deepEqual(actual.requestedPermissions,[]);assert.deepEqual(actual.activationEvents,[]);assert.deepEqual(actual.requires,[]);
 assert.equal(actual.entrypoints.client,'./client.ts');
 const entry=new URL('../../plugins/diagnostics-page/client.ts',import.meta.url);
 assert.ok(existsSync(entry),'thin diagnostics factory is absent');
 const candidate=await import(entry.href) as {DIAGNOSTICS_PAGE_DESCRIPTOR:PrimaryPageDescriptor;createDiagnosticsPageClientModule:(render:()=>unknown)=>PluginModule};
 assert.deepEqual(candidate.DIAGNOSTICS_PAGE_DESCRIPTOR,descriptor);
 const runtime=createPluginRuntime();let renders=0;
 assert.equal(runtime.register(actual,candidate.createDiagnosticsPageClientModule(()=>{renders++;return 'injected';})).ok,true);
 assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
 const rows=collectPrimaryPages(runtime,[{owner,descriptor:candidate.DIAGNOSTICS_PAGE_DESCRIPTOR}]);
 assert.equal(rows.length,1);assert.equal(rows[0].key,key);assert.equal(rows[0].navKey,'diagnostics');assert.equal(renders,0);
 assert.deepEqual(renderPrimaryPageSafely(rows[0]),{ok:true,node:'injected'});assert.equal(renders,1);
});

test('P05A-R02 actual runtime deactivation withdraws alias and canonical route, reenable restores it',async()=>{
 const f=await fixture();
 assert.equal(resolvePrimaryNavKey(f.active(),'diagnostics'),'diagnostics');
 assert.equal(resolvePrimaryNavKey(f.active(),key),'diagnostics');assert.equal(f.renders(),0);
 assert.equal((await f.runtime.deactivate(owner)).ok,true);
 assert.deepEqual(f.active(),[]);
 assert.equal(resolvePrimaryNavKey(f.active(),key),'projects');
 assert.equal(resolvePrimaryNavKey(f.active(),'diagnostics'),'projects','inactive alias must not reach old core page');
 assert.equal((await f.runtime.activate(owner))?.status,'ACTIVE');
 assert.equal(resolvePrimaryNavKey(f.active(),'diagnostics'),'diagnostics');
});

test('P05A-R03 reserved diagnostic canonical identity without trusted metadata does not grant route',async()=>{
 const f=await fixture();const untrusted=collectPrimaryPages(f.runtime);
 assert.equal(untrusted.length,1);assert.equal(untrusted[0].navKey,key);
 assert.equal(resolvePrimaryNavKey(untrusted,key),'projects');
 assert.equal(resolvePrimaryNavKey(untrusted,'diagnostics'),'projects');
});

test('P05A-R04 duplicate active exact identity is ambiguous and fails closed',async()=>{
 const f=await fixture(),row=f.active()[0],rows=[row,row];
 assert.equal(resolvePrimaryNavKey(rows,key),'projects');
 assert.equal(resolvePrimaryNavKey(rows,'diagnostics'),'projects');
});

test('P05A-R05 installed but inactive diagnostics is represented once and not visible on rail',async()=>{
 const f=await fixture();assert.equal((await f.runtime.deactivate(owner)).ok,true);
 const installed=f.installed();assert.equal(installed.length,1);
 const rows=projectNavigationItems(f.active(),installed);
 const diag=rows.filter(r=>r.owner===owner);
 assert.equal(diag.length,1);assert.equal(diag[0].key,'diagnostics');
 assert.equal(diag[0].available,false);assert.equal(diag[0].visible,false);
 assert.equal(diag[0].configurable,true);
});

test('P05A-R06 active navigation preserves single stable alias, glyph and hidden preference; route remains accessible',async()=>{
 const f=await fixture();
 const rows=projectNavigationItems(f.active(),f.installed(),[{key:'diagnostics',position:'bottom',hidden:true}]);
 const diag=rows.filter(r=>r.owner===owner);
 assert.equal(diag.length,1);assert.equal(diag[0].key,'diagnostics');assert.equal(diag[0].glyph,'diagnostics');
 assert.equal(diag[0].position,'bottom');assert.equal(diag[0].available,true);assert.equal(diag[0].visible,false);
 assert.equal(resolvePrimaryNavKey(f.active(),'diagnostics'),'diagnostics');
});

test('P05A-R07 command listing and execution fail closed when diagnostics is unavailable, including stale enabled listing',()=>{
 const available={...scope,diagnosticsAvailable:true};
 const unavailable={...scope,diagnosticsAvailable:false};
 assert.equal(listWorkbenchCommands(available).find(r=>r.id===command)?.enabled,true);
 assert.deepEqual(resolveWorkbenchAction(available,command),{type:'SET_NAV_KEY',key:'diagnostics'});
 assert.equal(resolveWorkbenchAction(unavailable,command),null);
 assert.equal(listWorkbenchCommands(unavailable).find(r=>r.id===command)?.enabled,false);
 assert.equal(resolveWorkbenchAction(scope,command),null);
 assert.equal(resolveWorkbenchAction({...available,navKey:'diagnostics'},command),null);
});

test('P05A-R08 diagnostic activation survives preference reload and does not change legacy preference bytes or DSH policy',()=>{
 const bytes=new Map<string,string>(),storage={getItem:(k:string)=>bytes.get(k)??null,setItem:(k:string,v:string)=>{bytes.set(k,v);}};
 const before=createPluginPreferenceStore(storage);
 assert.equal(before.set('weavespace.markdown',false),true);
 const old=bytes.get(PLUGIN_PREFERENCES_STORAGE_KEY);
 assert.equal(isPersistablePluginId(owner),true);
 assert.equal(before.set(owner,false),true);
 const reloaded=createPluginPreferenceStore(storage);
 assert.equal(reloaded.get(owner),false);assert.equal(shouldActivatePlugin(owner,true,reloaded),false);
 assert.equal(bytes.get(PLUGIN_PREFERENCES_STORAGE_KEY),old);
 assert.equal(JSON.parse(bytes.get(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY)!).overrides[owner],false);
 assert.equal(reloaded.set(owner,true),true);assert.equal(createPluginPreferenceStore(storage).get(owner),true);
 assert.equal(shouldActivatePlugin('weavespace.dsh-ai',true,reloaded),false);
});

test('P05A-R09 old core business fallback is removed; real production App owns injection',()=>{
 const shell=source('apps/shell/src/layout/ShellLayout.tsx');
 assert.equal(shell.includes('WorkbenchSectionPage'),false,'legacy independent-page wrapper must be removed from ShellLayout');
 assert.equal(shell.includes('DiagnosticCenter'),false,'ShellLayout must not hard-code the diagnostics business renderer');
 const app=source('apps/shell/src/App.tsx');
 assert.equal(app.includes('DiagnosticCenter'),true,'production composition must inject actual view');
});
test('P05A-R10 V1 persistence retains all four compatible keys; other three core routes and invalid routes keep behavior',()=>{
 for(const alias of ['projects','trash','plugins','diagnostics'])assert.equal(persistableNavKey(alias),alias);
 for(const alias of ['projects','plugins'])assert.equal(resolvePrimaryNavKey([],alias),alias);
 for(const alias of ['trash','diagnostics'])assert.equal(resolvePrimaryNavKey([],alias),'projects');
 assert.equal(resolvePrimaryNavKey([],'not-a-route'),'projects');
 assert.equal(persistableNavKey('plugin:example.ordinary:page'),'projects');
});
