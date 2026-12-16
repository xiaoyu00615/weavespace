import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPluginRuntime,type PluginModule} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import {collectPrimaryPages,collectInstalledPrimaryPages,findActiveCorePage,resolvePrimaryNavKey,persistableNavKey,renderPrimaryPageSafely,PRIMARY_PAGE_CAPABILITY as cap} from '../../apps/shell/src/capabilities/primary-pages.ts';
import {projectNavigationItems} from '../../apps/shell/src/navigation/navigation-model.ts';
import {createPluginPreferenceStore,isPersistablePluginId,PLUGIN_PREFERENCES_STORAGE_KEY,EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY} from '../../apps/shell/src/preferences/workbench-preferences.ts';
import {listWorkbenchCommands,resolveWorkbenchAction} from '../../apps/shell/src/commands/workbench-commands.ts';

const owner='weavespace.project-workbench',key='plugin:weavespace.project-workbench:projects';
const descriptor:PrimaryPageDescriptor={id:'projects',title:'项目',position:'top',order:0,apiVersion:1};
const trusted=[{owner,descriptor}];
const manifest:PluginManifest={id:owner,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[cap],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.ts'}};
const source=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
async function fixture(){
 const runtime=createPluginRuntime();let renders=0;
 assert.equal(runtime.register(manifest,{capabilities:{[cap]:{...descriptor,render(){renders++;return 'fixture';}}}}).ok,true);
 assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
 return {runtime,active:()=>collectPrimaryPages(runtime,trusted),renders:()=>renders};
}
async function bundled(){
 const m=new URL('../../plugins/project-workbench/manifest.json',import.meta.url);
 assert.ok(existsSync(m),'bundled workbench manifest missing');
 const actual=JSON.parse(readFileSync(m,'utf8')) as PluginManifest;
 const entry=new URL('../../plugins/project-workbench/client.ts',import.meta.url);
 assert.ok(existsSync(entry),'bundled thin client missing');
 const factory=await import(entry.href) as {PROJECT_WORKBENCH_DESCRIPTOR:PrimaryPageDescriptor;createProjectWorkbenchClientModule:(render:()=>unknown)=>PluginModule};
 return {actual,factory};
}
test('P06A-R01 real manifest and thin factory give exact trusted page without discovery render',async()=>{
 const {actual,factory}=await bundled();
 assert.equal(actual.id,owner);assert.deepEqual(actual.provides,[cap,'workspace.page-region']);
 assert.deepEqual(actual.fileExtensions,[]);assert.deepEqual(actual.requires,[]);assert.deepEqual(actual.requestedPermissions,[]);assert.deepEqual(actual.activationEvents,[]);assert.equal(actual.entrypoints.client,'./client.ts');
 assert.deepEqual(factory.PROJECT_WORKBENCH_DESCRIPTOR,descriptor);
 const r=createPluginRuntime();let renders=0;
 assert.equal(r.register(actual,factory.createProjectWorkbenchClientModule(()=>{renders++;return 'injected';})).ok,true);
 const meta=collectInstalledPrimaryPages(r,trusted);assert.equal(meta.length,1);assert.equal('render' in meta[0],false);
 assert.equal(collectPrimaryPages(r,trusted).length,0);
 assert.equal((await r.activate(owner))?.status,'ACTIVE');
 const rows=collectPrimaryPages(r,trusted);assert.equal(rows.length,1);assert.equal(rows[0].key,key);assert.equal(rows[0].navKey,'projects');assert.equal(renders,0);
 assert.deepEqual(renderPrimaryPageSafely(rows[0]),{ok:true,node:'injected'});assert.equal(renders,1);
});
test('P06A-R02 actual module refuses normal and forced deactivation',async()=>{
 const {actual,factory}=await bundled();const r=createPluginRuntime();
 assert.equal(r.register(actual,factory.createProjectWorkbenchClientModule(()=>null)).ok,true);
 assert.equal((await r.activate(owner))?.status,'ACTIVE');
 for(const opts of [{},{force:true}]){
  const result=await r.deactivate(owner,opts);assert.equal(result.ok,false);assert.equal(result.errorCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
  assert.equal(r.status(owner)?.status,'ACTIVE');assert.equal(collectPrimaryPages(r,trusted).length,1);
 }
});
test('P06A-R03 reserved canonical without trusted owner resolves to protected recovery, never spoof route',async()=>{
 const f=await fixture(),untrusted=collectPrimaryPages(f.runtime);
 assert.equal(untrusted.length,1);assert.equal(untrusted[0].navKey,key);assert.equal(findActiveCorePage(untrusted,'projects'),undefined);
 assert.equal(resolvePrimaryNavKey(untrusted,key),'projects','untrusted canonical must not remain an executable plugin route');
 assert.equal(resolvePrimaryNavKey([],'projects'),'projects');assert.equal(resolvePrimaryNavKey([],key),'projects');
 assert.equal(f.renders(),0);
});
test('P06A-R04 trusted exact identity, duplicate rejection and no discovery render',async()=>{
 const f=await fixture(),rows=f.active();
 assert.equal(rows.length,1);assert.equal(findActiveCorePage(rows,'projects'),rows[0]);assert.equal(resolvePrimaryNavKey(rows,key),'projects');
 assert.equal(findActiveCorePage([rows[0],rows[0]],'projects'),undefined);
 assert.equal(resolvePrimaryNavKey([rows[0],rows[0]],key),'projects');assert.equal(f.renders(),0);
});
test('P06A-R05 protected rail row remains unique, first and reachable without granting view ownership',async()=>{
 const f=await fixture(),active=f.active(),installed=collectInstalledPrimaryPages(f.runtime,trusted);
 for(const pages of [active,[],[active[0],active[0]]]){
  const rows=projectNavigationItems(pages,installed,[{key:'projects',position:'bottom',hidden:true}]);
  const matches=rows.filter(r=>r.owner===owner);assert.equal(matches.length,1);const row=matches[0];
  assert.equal(row.key,'projects');assert.equal(row.protected,true);assert.equal(row.visible,true);assert.equal(row.position,'top');assert.equal(row.canHide,false);assert.equal(row.canMoveGroup,false);assert.equal(row.canReorder,false);assert.equal(rows[0],row);
 }
});
test('P06A-R06 V1 nav persistence and unrelated routes unchanged',()=>{
 for(const alias of ['projects','plugins','trash','diagnostics'])assert.equal(persistableNavKey(alias),alias);
 assert.equal(persistableNavKey(key),'projects');assert.equal(resolvePrimaryNavKey([],'plugins'),'plugins');
 assert.equal(resolvePrimaryNavKey([],'trash'),'projects');assert.equal(resolvePrimaryNavKey([],'diagnostics'),'projects');
 const plugin='plugin:example.other:page' as const;assert.equal(resolvePrimaryNavKey([{key:plugin,navKey:plugin}],plugin),plugin);
});
test('P06A-R07 protected owner cannot persist false and unrelated preference bytes stay unchanged',()=>{
 const bytes=new Map<string,string>();const store=createPluginPreferenceStore({getItem:k=>bytes.get(k)??null,setItem:(k,v)=>{bytes.set(k,v);}});
 assert.equal(store.set('weavespace.markdown',false),true);assert.equal(store.set('weavespace.trash-page',false),true);
 const before=[bytes.get(PLUGIN_PREFERENCES_STORAGE_KEY),bytes.get(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY)];
 assert.equal(isPersistablePluginId(owner),false);assert.equal(store.set(owner,false),false);assert.equal(store.get(owner),undefined);
 assert.deepEqual([bytes.get(PLUGIN_PREFERENCES_STORAGE_KEY),bytes.get(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY)],before);
});
test('P06A-R08 composition provides one retained contribution, not legacy direct business JSX',()=>{
 const app=source('apps/shell/src/App.tsx'),shell=source('apps/shell/src/layout/ShellLayout.tsx');
 assert.match(app,/renderProjectWorkbenchPage\s*=/,'trusted App render port absent');
 assert.match(shell,/project-workspace/);assert.match(shell,/findActiveCorePage\([^)]*['"]projects['"]/,'retained host must resolve exact trusted owner');
 assert.doesNotMatch(shell,/<(?:ProjectTree|ProjectList|SplitWorkspace|DocumentToolbar|SideDock|BottomDock)\b/,'legacy direct business renderer remains');
});
test('P06A-R09 recovery explicitly blocks layout commands without blocking safe navigation',()=>{
 const scope={navKey:'projects' as const,navCollapsed:false,treeCollapsed:false,auxCollapsed:false,projectWorkbenchAvailable:false};
 for(const id of ['layout.project-sidebar','layout.context-panel']){
  assert.equal(listWorkbenchCommands(scope).find(r=>r.id===id)?.enabled,false);
  assert.equal(resolveWorkbenchAction(scope,id),null);
  const available={...scope,projectWorkbenchAvailable:true};
  assert.ok(resolveWorkbenchAction(available,id));
 }
 assert.deepEqual(resolveWorkbenchAction(scope,'navigate.plugins'),{type:'SET_NAV_KEY',key:'plugins'});
});
test('P06A-R10 existing safe render isolates failure, does not execute discovery',async()=>{
 const f=await fixture();assert.equal(f.renders(),0);
 assert.deepEqual(renderPrimaryPageSafely({render(){throw Error('intentional');}}),{ok:false});
 assert.deepEqual(renderPrimaryPageSafely(f.active()[0]),{ok:true,node:'fixture'});assert.equal(f.renders(),1);
});
