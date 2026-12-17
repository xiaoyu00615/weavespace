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
import * as dialog from '../../apps/shell/src/state/trash-dialog.ts';
import {trashLoadKey,trashBadgeCount} from '../../apps/shell/src/state/trash.ts';

const owner='weavespace.trash-page',key='plugin:'+owner+':trash';
const descriptor:PrimaryPageDescriptor={id:'trash',title:'回收区',position:'top',order:1,apiVersion:1};
const trusted=[{owner,descriptor}];
const manifest:PluginManifest={id:owner,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[cap],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.ts'}};
const scope={navKey:'projects' as const,navCollapsed:false,treeCollapsed:false,auxCollapsed:false};
const command='navigate.trash';
const source=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
async function fixture(){
 const runtime=createPluginRuntime();let renders=0;
 assert.equal(runtime.register(manifest,{capabilities:{[cap]:{...descriptor,render(){renders++;return 'trash-fixture';}}}}).ok,true);
 assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
 return {runtime,active:()=>collectPrimaryPages(runtime,trusted),installed:()=>collectInstalledPrimaryPages(runtime,trusted),renders:()=>renders};
}
test('P05B-R01 actual thin bundled manifest and factory contribute one exact page without discovery rendering',async()=>{
 const url=new URL('../../plugins/trash-page/manifest.json',import.meta.url);
 assert.ok(existsSync(url),'trash page manifest is absent');
 const actual=JSON.parse(readFileSync(url,'utf8')) as PluginManifest;
 assert.equal(actual.id,owner);assert.deepEqual(actual.provides,[cap]);
 assert.deepEqual(actual.requestedPermissions,[]);assert.deepEqual(actual.activationEvents,[]);assert.deepEqual(actual.requires,[]);
 assert.equal(actual.entrypoints.client,'./client.ts');
 const entry=new URL('../../plugins/trash-page/client.ts',import.meta.url);
 assert.ok(existsSync(entry));
 const candidate=await import(entry.href) as {TRASH_PAGE_DESCRIPTOR:PrimaryPageDescriptor;createTrashPageClientModule:(render:()=>unknown)=>PluginModule};
 assert.deepEqual(candidate.TRASH_PAGE_DESCRIPTOR,descriptor);
 const runtime=createPluginRuntime();let renders=0;
 assert.equal(runtime.register(actual,candidate.createTrashPageClientModule(()=>{renders++;return 'injected';})).ok,true);
 assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
 const rows=collectPrimaryPages(runtime,[{owner,descriptor:candidate.TRASH_PAGE_DESCRIPTOR}]);
 assert.equal(rows.length,1);assert.equal(rows[0].key,key);assert.equal(rows[0].navKey,'trash');assert.equal(renders,0);
 assert.deepEqual(renderPrimaryPageSafely(rows[0]),{ok:true,node:'injected'});assert.equal(renders,1);
});
test('P05B-R02 actual runtime deactivation withdraws both routes and reenable restores them',async()=>{
 const f=await fixture();
 assert.equal(resolvePrimaryNavKey(f.active(),'trash'),'trash');assert.equal(resolvePrimaryNavKey(f.active(),key),'trash');assert.equal(f.renders(),0);
 assert.equal((await f.runtime.deactivate(owner)).ok,true);
 assert.deepEqual(f.active(),[]);assert.equal(resolvePrimaryNavKey(f.active(),key),'projects');
 assert.equal(resolvePrimaryNavKey(f.active(),'trash'),'projects','inactive alias must not render old core page');
 assert.equal((await f.runtime.activate(owner))?.status,'ACTIVE');assert.equal(resolvePrimaryNavKey(f.active(),'trash'),'trash');
});
test('P05B-R03 reserved canonical identity without trusted metadata cannot grant route',async()=>{
 const f=await fixture(),untrusted=collectPrimaryPages(f.runtime);
 assert.equal(untrusted.length,1);assert.equal(untrusted[0].navKey,key);
 assert.equal(resolvePrimaryNavKey(untrusted,key),'projects');assert.equal(resolvePrimaryNavKey(untrusted,'trash'),'projects');
});
test('P05B-R04 duplicate exact identity fails closed for both routes',async()=>{
 const f=await fixture(),row=f.active()[0],rows=[row,row];
 assert.equal(resolvePrimaryNavKey(rows,key),'projects');assert.equal(resolvePrimaryNavKey(rows,'trash'),'projects');
});
test('P05B-R05 installed inactive page appears once in settings but not on the rail',async()=>{
 const f=await fixture();assert.equal((await f.runtime.deactivate(owner)).ok,true);
 const installed=f.installed();assert.equal(installed.length,1);
 const rows=projectNavigationItems(f.active(),installed).filter(r=>r.owner===owner);
 assert.equal(rows.length,1);assert.equal(rows[0].key,'trash');assert.equal(rows[0].available,false);assert.equal(rows[0].visible,false);assert.equal(rows[0].configurable,true);
});
test('P05B-R06 active hidden page retains original identity and reachable route',async()=>{
 const f=await fixture();
 const rows=projectNavigationItems(f.active(),f.installed(),[{key:'trash',position:'bottom',hidden:true}]).filter(r=>r.owner===owner);
 assert.equal(rows.length,1);assert.equal(rows[0].key,'trash');assert.equal(rows[0].glyph,'trash');assert.equal(rows[0].position,'bottom');assert.equal(rows[0].available,true);assert.equal(rows[0].visible,false);
 assert.equal(resolvePrimaryNavKey(f.active(),'trash'),'trash');
});
test('P05B-R07 command listing and action fail closed against current availability',()=>{
 const available={...scope,trashAvailable:true},unavailable={...scope,trashAvailable:false};
 assert.equal(listWorkbenchCommands(available).find(r=>r.id===command)?.enabled,true);
 assert.deepEqual(resolveWorkbenchAction(available,command),{type:'SET_NAV_KEY',key:'trash'});
 assert.equal(resolveWorkbenchAction(unavailable,command),null);
 assert.equal(listWorkbenchCommands(unavailable).find(r=>r.id===command)?.enabled,false);
 assert.equal(resolveWorkbenchAction(scope,command),null);
 assert.equal(resolveWorkbenchAction({...available,navKey:'trash'},command),null);
});
test('P05B-R08 exact preference identity survives reload and preserves previous owners and legacy bytes',()=>{
 const bytes=new Map<string,string>(),storage={getItem:(k:string)=>bytes.get(k)??null,setItem:(k:string,v:string)=>{bytes.set(k,v);}};
 const before=createPluginPreferenceStore(storage);
 assert.equal(before.set('weavespace.markdown',false),true);assert.equal(before.set('weavespace.diagnostics-page',false),true);
 const old=bytes.get(PLUGIN_PREFERENCES_STORAGE_KEY);
 assert.equal(isPersistablePluginId(owner),true);assert.equal(before.set(owner,false),true);
 const reloaded=createPluginPreferenceStore(storage);
 assert.equal(reloaded.get(owner),false);assert.equal(shouldActivatePlugin(owner,true,reloaded),false);assert.equal(reloaded.get('weavespace.diagnostics-page'),false);
 assert.equal(bytes.get(PLUGIN_PREFERENCES_STORAGE_KEY),old);
 assert.equal(JSON.parse(bytes.get(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY)!).overrides[owner],false);
 assert.equal(reloaded.set(owner,true),true);assert.equal(createPluginPreferenceStore(storage).get(owner),true);
 assert.equal(shouldActivatePlugin('weavespace.dsh-ai',true,reloaded),false);
});
test('P05B-R09 old core business fallback is removed; real production App owns injection',()=>{
 const shell=source('apps/shell/src/layout/ShellLayout.tsx');
 assert.equal(shell.includes('WorkbenchSectionPage'),false,'legacy independent-page wrapper must be removed from ShellLayout');
 assert.equal(shell.includes('TrashPanel'),false,'ShellLayout must not hard-code the trash business renderer');
 const app=source('apps/shell/src/App.tsx');
 assert.equal(app.includes('renderTrashPage={()=><TrashPanel/>'),true);
});
test('P05B-R10 V1 four keys and already migrated diagnostics remain compatible',()=>{
 for(const alias of ['projects','trash','plugins','diagnostics'])assert.equal(persistableNavKey(alias),alias);
 for(const alias of ['projects','plugins'])assert.equal(resolvePrimaryNavKey([],alias),alias);
 assert.equal(resolvePrimaryNavKey([],'diagnostics'),'projects');
 assert.equal(resolvePrimaryNavKey([],'plugin:weavespace.diagnostics-page:diagnostics'),'projects');
 assert.equal(resolvePrimaryNavKey([],'not-a-route'),'projects');
 assert.equal(persistableNavKey('plugin:example.ordinary:page'),'projects');
});
test('P05B-R11 result navigation preserves operation outcome and refuses stale destinations',()=>{
 type State=dialog.TrashDeleteDialogState;type Choice={key:'trash'|'plugins';label:string;hint?:string};
 const api=dialog as typeof dialog&{trashResultNavigation?:(s:State|null,available:boolean)=>Choice|null;resolveTrashResultNavigation?:(s:State|null,displayedKey:Choice['key'],available:boolean)=>Choice['key']|null};
 assert.equal(typeof api.trashResultNavigation,'function','result navigation decision is absent');
 assert.equal(typeof api.resolveTrashResultNavigation,'function');
 const choose=api.trashResultNavigation!,resolve=api.resolveTrashResultNavigation!;
 const base=dialog.openTrashDelete({projectId:'project-a',path:'a.md',reasons:[],workspaceKey:'ws-a',epoch:1});
 const applied={...base,phase:'result' as const,result:{tone:'ok' as const,body:'已移入回收区'}};
 const unknown={...base,phase:'result' as const,result:{tone:'warn' as const,body:'结果未确认（不会自动重发）'}};
 const error={...base,phase:'result' as const,result:{tone:'error' as const,body:'拒绝'}};
 for(const s of [applied,unknown]){
  const before=JSON.stringify(s);assert.equal(choose(s,true)?.key,'trash');assert.equal(choose(s,true)?.label,'查看回收区');
  const off=choose(s,false);assert.equal(off?.key,'plugins');assert.equal(off?.label,'前往插件管理');assert.match(off?.hint??'',/未启用.*重新启用/);
  assert.equal(resolve(s,'trash',true),'trash');assert.equal(resolve(s,'plugins',false),'plugins');
  assert.equal(resolve(s,'trash',false),null);assert.equal(resolve(s,'plugins',true),null);
  assert.equal(JSON.stringify(s),before);
 }
 for(const s of [base,error,null]){assert.equal(choose(s,true),null);assert.equal(choose(s,false),null);assert.equal(resolve(s,'trash',true),null);}
 const ui=source('apps/shell/src/components/TrashDeleteDialog.tsx');
 assert.match(ui,/trashResultNavigation\(/);assert.match(ui,/resolveTrashResultNavigation\(/);assert.match(ui,/registry\.primaryPages\(/);
});
test('P05B-R12 independent project load and badge, global provider and file confirmation remain in baseline',()=>{
 const a={mode:'live' as const,workspaceMode:'multi' as const,workspaceKey:'ws-a',projectId:'project-a'};
 assert.notEqual(trashLoadKey(a),trashLoadKey({...a,workspaceKey:'ws-b'}));assert.equal(trashLoadKey({...a,mode:'demo'}),null);
 assert.equal(trashBadgeCount(undefined,'live','project-a'),null);
 const loaded={loaded:true,count:3} as NonNullable<Parameters<typeof trashBadgeCount>[0]>;
 assert.equal(trashBadgeCount(loaded,'live','project-a'),3);assert.equal(trashBadgeCount(loaded,'demo','project-a'),null);
 const app=source('apps/shell/src/App.tsx');assert.match(app,/<TrashProvider>[\s\S]*<ShellLayout\s*\/>[\s\S]*<TrashDeleteDialog\s*\/>[\s\S]*<\/TrashProvider>/);
 assert.match(source('apps/shell/src/components/TreeCommandsContext.tsx'),/trash\.openDelete\(projectId, path\)/);
 assert.match(source('apps/shell/src/state/TrashContext.tsx'),/void controller\.load\(current\.activeProjectId\)/);
});
