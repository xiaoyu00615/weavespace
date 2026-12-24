import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPluginRuntime,type PluginModule} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import {collectPrimaryPages,collectInstalledPrimaryPages,findActiveCorePage,resolvePrimaryNavKey,persistableNavKey,renderPrimaryPageSafely} from '../../apps/shell/src/capabilities/primary-pages.ts';
import {projectNavigationItems} from '../../apps/shell/src/navigation/navigation-model.ts';
import {projectPageRegionPlacements,type PageRegionContribution,type PageRegionProjection} from '../../apps/shell/src/capabilities/page-regions.ts';
import {getPluginCategoryCounts,filterPluginCatalog} from '../../apps/shell/src/components/plugin-catalog/catalog-model.ts';
import {createPluginPreferenceStore,readPluginCatalogViewMode,writePluginCatalogViewMode} from '../../apps/shell/src/preferences/workbench-preferences.ts';
import {WORKBENCH_CATALOG_PLACEMENTS,WORKBENCH_PANEL_IDENTITIES} from '../../packages/contracts/project-workbench-regions.ts';
import {getPluginManagerRecoveryAction,isTrustedPluginManager,PLUGIN_MANAGER_OWNER} from '../../apps/shell/src/capabilities/plugin-manager-recovery-model.ts';

const primary='workspace.primary-page',side='workspace.side-panel',adapter='ai.model-adapter';
const owner='weavespace.plugin-manager',key='plugin:weavespace.plugin-manager:plugins';
const descriptor:PrimaryPageDescriptor={id:'plugins',title:'插件',position:'top',order:2,apiVersion:1};
const manifest=(id:string,provides:string[]):PluginManifest=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides,requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}});
const source=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
async function bundled(){
 const file=new URL('../../plugins/plugin-manager/manifest.json',import.meta.url);
 assert.ok(existsSync(file),'P07 bundled manager manifest missing');
 const actual=JSON.parse(readFileSync(file,'utf8')) as PluginManifest;
 const entry=new URL('../../plugins/plugin-manager/client.ts',import.meta.url);
 assert.ok(existsSync(entry),'P07 bundled manager client missing');
 const factory=await import(entry.href) as {PLUGIN_MANAGER_DESCRIPTOR:PrimaryPageDescriptor;createPluginManagerClientModule:(render:()=>unknown)=>PluginModule};
 return {actual,factory};
}
async function managerFixture(){
 const r=createPluginRuntime();let renders=0;
 assert.equal(r.register(manifest(owner,[primary]),{capabilities:{[primary]:{...descriptor,render(){renders++;return 'fixture';}}}}).ok,true);
 assert.equal((await r.activate(owner))?.status,'ACTIVE');
 return {r,renders:()=>renders};
}

test('P07-R01 real manager manifest and thin module publish exact trusted primary page',async()=>{
 const {actual,factory}=await bundled();
 assert.equal(actual.id,owner);assert.deepEqual(actual.provides,[primary]);
 assert.deepEqual(actual.fileExtensions,[]);assert.deepEqual(actual.requires,[]);assert.deepEqual(actual.requestedPermissions,[]);
 assert.equal(actual.entrypoints.client,'./client.ts');assert.deepEqual(factory.PLUGIN_MANAGER_DESCRIPTOR,descriptor);
 const r=createPluginRuntime();let renders=0;
 assert.equal(r.register(actual,factory.createPluginManagerClientModule(()=>{renders++;return 'manager';})).ok,true);
 const trusted=[{owner,descriptor}],installed=collectInstalledPrimaryPages(r,trusted);
 assert.equal(installed.length,1);assert.equal('render' in installed[0],false);
 assert.equal(collectPrimaryPages(r,trusted).length,0);
 assert.equal((await r.activate(owner))?.status,'ACTIVE');
 const pages=collectPrimaryPages(r,trusted);assert.equal(pages.length,1);assert.equal(findActiveCorePage(pages,'plugins')?.key,key);
 assert.equal(renders,0);assert.deepEqual(renderPrimaryPageSafely(pages[0]),{ok:true,node:'manager'});assert.equal(renders,1);
});
test('P07-R02 actual manager refuses ordinary and forced stop',async()=>{
 const {actual,factory}=await bundled(),r=createPluginRuntime();
 assert.equal(r.register(actual,factory.createPluginManagerClientModule(()=>null)).ok,true);
 assert.equal((await r.activate(owner))?.status,'ACTIVE');
 for(const options of [{},{force:true}]){
  const result=await r.deactivate(owner,options);assert.equal(result.ok,false);assert.equal(result.errorCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
  assert.equal(r.status(owner)?.status,'ACTIVE');
 }
});
test('P07-R03 protected canonical resolves to recovery even with missing or spoofed contribution',async()=>{
 const f=await managerFixture(),spoof=collectPrimaryPages(f.r),trusted=collectPrimaryPages(f.r,[{owner,descriptor}]);
 assert.equal(spoof[0].navKey,key);assert.equal(findActiveCorePage(spoof,'plugins'),undefined);
 assert.equal(resolvePrimaryNavKey(spoof,key),'plugins','spoof cannot retain executable canonical route');
 assert.equal(resolvePrimaryNavKey([],key),'plugins');assert.equal(resolvePrimaryNavKey([],'plugins'),'plugins');
 assert.equal(resolvePrimaryNavKey(trusted,key),'plugins');assert.equal(findActiveCorePage([...trusted,...trusted],'plugins'),undefined);
 assert.equal(f.renders(),0);
});
const row=(pluginId:string,status='ACTIVE',capabilities:readonly string[]=[side],host=false)=>({
 pluginId,status,capabilities,fileExtensions:[],displayName:pluginId,entrypoints:host?{host:'./host.ts'}:{client:'./client.ts'},
});
type Row=ReturnType<typeof row>;
const workbench='plugin:weavespace.project-workbench:projects' as const;
const other='plugin:example.other:page' as const;
const regions:readonly PageRegionContribution[]=[
 {owner:'weavespace.project-workbench',pageId:'projects',pageKey:workbench,id:'side-dock',role:'side-dock',layout:'tabs',order:0,capacity:32,allowedCapabilities:[side]},
 {owner:'example.other',pageId:'page',pageKey:other,id:'other-side',role:'side-dock',layout:'tabs',order:0,capacity:1,allowedCapabilities:[side]},
];
const installedPages=[
 {owner:'weavespace.project-workbench',key:workbench,navKey:'projects' as const,id:'projects',title:'项目',position:'top' as const,order:0,apiVersion:1 as const},
 {owner:'example.other',key:other,navKey:other,id:'page',title:'Other',position:'top' as const,order:1,apiVersion:1 as const},
];
const target={pageKey:workbench,regionId:'side-dock'};
const target2={pageKey:other,regionId:'other-side'};
function projection(){
 return projectPageRegionPlacements(regions,[
  {owner:'example.shared',key:'example.shared:panel',id:'panel',order:0,placements:[target,target2]},
  {owner:'example.rejected',key:'example.rejected:panel',id:'panel',order:10,placements:[target2]},
 ],[]);
}
test('P07-R04 old catalog unique count, category and query remain positive controls',()=>{
 const a=row('example.shared'),b=row('example.host','ACTIVE',[adapter],true);
 assert.equal(getPluginCategoryCounts([a,a,b]).all,2);
 assert.deepEqual(filterPluginCatalog([a,a,b],{category:'side-panels',status:'enabled',query:'SHARED'}).map(p=>p.pluginId),[a.pluginId]);
});
test('P07-R05 old protected rail and preference storage remain positive controls',()=>{
 const nav=projectNavigationItems([],[],[{key:'plugins',position:'bottom',hidden:true}]).filter(p=>p.key==='plugins');
 assert.equal(nav.length,1);assert.equal(nav[0].visible,true);assert.equal(nav[0].canHide,false);assert.equal(nav[0].canMoveGroup,false);
 assert.equal(nav[0].canReorder,true);assert.equal(persistableNavKey('plugins'),'plugins');
 const values=new Map<string,string>(),storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};
 assert.equal(writePluginCatalogViewMode(storage,'list'),true);const before=[...values];
 assert.equal(createPluginPreferenceStore(storage).set(owner,false),false);assert.equal(readPluginCatalogViewMode(storage),'list');assert.deepEqual([...values],before);
});
test('P07-R06 original P04 projection accepts two exact tuples and rejects capacity overflow',()=>{
 const actual=projection();assert.equal(actual.placements.length,2);
 assert.ok(actual.placements.every(p=>p.pluginId==='example.shared'));
 assert.ok(actual.rejected.some(p=>p.pluginId==='example.rejected'&&p.reason==='capacity-exceeded'));
});

type Declaration={pluginId:string;contributionLocalId:string;capability:typeof side;apiVersion:1;pageKey:string;regionId:string};
type Input={plugins:readonly Row[];installedPages:readonly typeof installedPages[number][];activePages:readonly typeof installedPages[number][];regions:readonly PageRegionContribution[];projection:PageRegionProjection;declarations:readonly Declaration[]};
type Location={pageKey:string;regionId:string;contributionLocalId:string;state:'declared'|'accepted'};
type CatalogRow={pluginId:string;conflict:boolean;group:'page'|'global-service'|'unplaced';locations:readonly Location[];ownedPages:readonly string[];activeOwnedPages:readonly string[]};
type Output={rows:readonly CatalogRow[];pluginCount:number;activeCount:number;placementCount:number};
type Project=(input:Input)=>Output;
async function api():Promise<Project>{
 const url=new URL('../../apps/shell/src/components/plugin-catalog/catalog-placement-model.ts',import.meta.url);
 assert.ok(existsSync(url),'P07 catalog placement projection not implemented');
 const loaded=await import(url.href) as {projectPluginCatalog:Project};
 assert.equal(typeof loaded.projectPluginCatalog,'function');return loaded.projectPluginCatalog;
}
const decl=(pluginId:string,regionId='side-dock',pageKey:string=workbench):Declaration=>({pluginId,contributionLocalId:'panel',capability:side,apiVersion:1,pageKey,regionId});
function input(overrides:Partial<Input>={}):Input{return {
 plugins:[row('weavespace.project-workbench','ACTIVE',[primary]),row('example.other','ACTIVE',[primary]),row('example.shared'),row('example.rejected'),row('example.disabled','INACTIVE'),row('example.host','ACTIVE',[adapter],true),row('example.unknown','REGISTERED',['future.unknown'])],
 installedPages,activePages:installedPages,regions,projection:projection(),declarations:[decl('example.shared'),decl('example.disabled')],...overrides,
};}
const find=(result:Output,id:string)=>{const item=result.rows.find(r=>r.pluginId===id);assert.ok(item,id);return item;};
test('P07-R07 one plugin identity across accepted placements and distinct installed/active counts',async()=>{
 const project=await api(),f=input(),result=project({...f,plugins:[...f.plugins,f.plugins[2]]});
 assert.equal(result.pluginCount,7);assert.equal(result.rows.length,7);assert.equal(result.activeCount,5);assert.equal(result.placementCount,2);
 const locations=find(result,'example.shared').locations;
 assert.deepEqual(locations.filter(l=>l.state==='accepted').map(l=>[l.pageKey,l.regionId,l.contributionLocalId]).sort(),[[other,'other-side','panel'],[workbench,'side-dock','panel']].sort());
 assert.equal(find(result,'example.shared').conflict,false);
 assert.deepEqual(find(result,'weavespace.project-workbench').ownedPages,[workbench]);
 assert.deepEqual(find(result,'weavespace.project-workbench').activeOwnedPages,[workbench]);
 assert.deepEqual(find(result,'example.other').ownedPages,[other]);
});
test('P07-R08 inactive trusted declaration is not an accepted placement and unknown legacy is not invented',async()=>{
 const project=await api(),result=project(input());
 assert.deepEqual(find(result,'example.disabled').locations,[{pageKey:workbench,regionId:'side-dock',contributionLocalId:'panel',state:'declared'}]);
 assert.deepEqual(find(result,'example.unknown').locations,[]);
 assert.deepEqual(find(result,'example.rejected').locations,[]);
});
test('P07-R09 conflicting owner facts are not first-row authority',async()=>{
 const project=await api(),f=input(),duplicate=row('example.shared','INACTIVE');
 for(const plugins of [[...f.plugins,duplicate],[duplicate,...f.plugins]]){
  const result=project({...f,plugins});
  assert.equal(result.pluginCount,7);assert.equal(find(result,'example.shared').conflict,true);
  assert.deepEqual(find(result,'example.shared').locations,[]);assert.equal(result.placementCount,0);
 }
});
test('P07-R10 host-only verified adapter is global, unknown capability remains unplaced',async()=>{
 const result=(await api())(input());
 assert.equal(find(result,'example.host').group,'global-service');assert.deepEqual(find(result,'example.host').locations,[]);
 assert.equal(find(result,'example.unknown').group,'unplaced');
});
test('P07-R11 missing owner, wrong capability, unknown target and missing active region cannot invent attachment',async()=>{
 const f=input(),result=(await api())({...f,regions:[],activePages:[],declarations:[decl('example.missing'),decl('example.host'),decl('example.disabled','foreign')]});
 assert.equal(result.placementCount,0);assert.equal(result.rows.some(r=>r.pluginId==='example.missing'),false);
 for(const id of ['example.host','example.disabled','example.shared'])assert.deepEqual(find(result,id).locations,[]);
});
test('P07-R12 App and CapabilityProvider expose the trusted manager render port',()=>{
 const app=source('apps/shell/src/App.tsx'),context=source('apps/shell/src/capabilities/CapabilityContext.tsx'),registry=source('apps/shell/src/capabilities/registry.ts');
 assert.match(app,/renderPluginManagerPage/);
 assert.match(context,/renderPluginManagerPage/);
 assert.match(registry,/pluginManagerManifest/);
 assert.match(registry,/createPluginManagerClientModule/);
 assert.match(registry,/PLUGIN_MANAGER_DESCRIPTOR/);
});

test('P07-R13 built-in inactive placement declarations share exact identities with their clients and manifests',()=>{
 const declarations=WORKBENCH_CATALOG_PLACEMENTS;
 assert.equal(Object.isFrozen(declarations),true);
 assert.deepEqual(declarations.map(d=>[d.pluginId,d.contributionLocalId,d.capability,d.apiVersion,d.pageKey,d.regionId]),[
  ['weavespace.workspace-summary','pane-summary','workspace.side-panel',1,workbench,'side-dock'],
  ['weavespace.ai-chat','ai-chat','workspace.side-panel',1,workbench,'side-dock'],
  ['weavespace.dock-status','workspace-status','workspace.bottom-panel',1,workbench,'bottom-dock'],
  ['weavespace.terminal','terminal','workspace.bottom-panel',1,workbench,'bottom-dock'],
 ]);
 assert.deepEqual(WORKBENCH_PANEL_IDENTITIES.aiChat,{pluginId:'weavespace.ai-chat',contributionLocalId:'ai-chat',capability:'workspace.side-panel'});
 for(const [manifestPath,clientPath,declaration] of [
  ['plugins/workspace-summary/manifest.json','plugins/workspace-summary/client.tsx',declarations[0]],
  ['plugins/ai-chat/manifest.json','plugins/ai-chat/client.tsx',declarations[1]],
  ['plugins/dock-status/manifest.json','plugins/dock-status/client.tsx',declarations[2]],
  ['plugins/terminal/manifest.json','plugins/terminal/client.tsx',declarations[3]],
 ] as const){
  const manifest=JSON.parse(source(manifestPath)) as {id:string;provides:string[]};
  assert.equal(manifest.id,declaration.pluginId);assert.ok(manifest.provides.includes(declaration.capability));
  assert.match(source(clientPath),new RegExp('WORKBENCH_PANEL_IDENTITIES'));
 }
 const registry=source('apps/shell/src/capabilities/registry.ts');
 assert.ok(registry.includes('pluginCatalogFacts()'));
 assert.ok(registry.includes('WORKBENCH_CATALOG_PLACEMENTS'));
 assert.equal(registry.includes('components/plugin-catalog'),false,'capability registry must not depend on catalog UI projection');assert.equal(registry.includes('projectPluginCatalog'),false);
});


test('P07-R14 plugin catalog UI is split into small composable modules',()=>{
 const panel=source('apps/shell/src/components/PluginPanel.tsx');
 for(const path of [
  'apps/shell/src/components/plugin-catalog/catalog-controls.tsx',
  'apps/shell/src/components/plugin-catalog/catalog-items.tsx',
  'apps/shell/src/components/plugin-catalog/catalog-details.tsx',
  'apps/shell/src/components/plugin-catalog/catalog-primitives.tsx',
 ]) assert.ok(existsSync(new URL('../../'+path,import.meta.url)),path+' missing');
 assert.ok(panel.split('\n').length<240,'PluginPanel must remain a thin composition root');
 assert.match(panel,/PluginCatalogHeader/);assert.match(panel,/PluginPlacementNav/);
 assert.ok(panel.includes('projectPluginCatalog'));assert.ok(panel.includes('registry.pluginCatalogFacts()'));
 assert.doesNotMatch(panel,/function PluginGlyph|function PluginStatus|function PluginAction|function PluginDetails/);
});

test('P07-R15 hierarchy navigation exposes page and region levels and details distinguish declared from accepted',()=>{
 const controls=source('apps/shell/src/components/plugin-catalog/catalog-controls.tsx');
 const details=source('apps/shell/src/components/plugin-catalog/catalog-details.tsx');
 const primitives=source('apps/shell/src/components/plugin-catalog/catalog-primitives.tsx');
 assert.match(controls,/data-catalog-page/);assert.match(controls,/data-catalog-region/);
 assert.match(controls,/data-catalog-depth="page"/);assert.match(controls,/data-catalog-depth="region"/);
 assert.match(controls,/item\.ownedPages/);
 assert.match(details,/data-placement-state/);
 assert.match(primitives,/已投放（可挂载）/);assert.match(primitives,/已声明（不代表已启用）/);
});

test('P07-R16 conflicting identity remains visible but cannot expose a plugin action',()=>{
 const panel=source('apps/shell/src/components/PluginPanel.tsx');
 const items=source('apps/shell/src/components/plugin-catalog/catalog-items.tsx');
 const primitives=source('apps/shell/src/components/plugin-catalog/catalog-primitives.tsx');
 assert.match(panel,/row\.conflict/);assert.match(panel,/!item\.conflict/);
 assert.match(items,/item\.plugin && !item\.conflict/);
 assert.match(items,/PluginUnavailableAction/);
 assert.match(primitives,/身份冲突时禁止启停/);
});


test('P07-R17 plugin manager manifest is a minimal bundled primary-page package',()=>{
 const manifestPath='plugins/plugin-manager/manifest.json';
 const file=new URL('../../'+manifestPath,import.meta.url);
 assert.ok(existsSync(file),'P07 manager manifest missing');
 const actual=JSON.parse(readFileSync(file,'utf8')) as PluginManifest & {displayName?:string;description?:string};
 assert.equal(actual.id,owner);
 assert.equal(actual.version,'0.1.0');
 assert.equal(actual.apiVersion,'0.1');
 assert.equal(actual.displayName,'插件管理');
 assert.match(actual.description??'',/管理.*插件/);
 assert.deepEqual(actual.fileExtensions,[]);
 assert.deepEqual(actual.provides,[primary]);
 assert.deepEqual(actual.requires,[]);
 assert.deepEqual(actual.requestedPermissions,[]);
 assert.deepEqual(actual.activationEvents,[]);
 assert.deepEqual(actual.entrypoints,{client:'./client.ts'});
 assert.deepEqual(Object.keys(actual).sort(),[
  'activationEvents','apiVersion','description','displayName','entrypoints','fileExtensions',
  'id','provides','requestedPermissions','requires','version',
 ].sort());
});

test('P07-R18 manager registration and protection are gated by the trusted render port',()=>{
 const registry=source('apps/shell/src/capabilities/registry.ts');
 assert.match(registry,/renderPluginManagerPage\?:\s*\(\)\s*=>\s*unknown/);
 assert.match(registry,/options\.renderPluginManagerPage\s*\?\s*\[\s*\{/);
 assert.match(registry,/pluginManagerManifest/);
 assert.match(registry,/createPluginManagerClientModule\(options\.renderPluginManagerPage\)/);
 assert.match(registry,/primaryPage:\s*PLUGIN_MANAGER_DESCRIPTOR/);
 assert.match(registry,/protectedPluginManagerRegistered/);
 assert.match(registry,/isProtectedPluginManager/);
 assert.match(registry,/isProtectedPluginManager\(plugin\.manifest\.id\)/);
 assert.match(registry,/isProtectedPluginManager\(record\.pluginId\)/);
 assert.match(registry,/isProtectedPluginManager\(pluginId\)/);
 assert.match(registry,/isProtectedWorkbench\(plugin\.manifest\.id\)\s*\|\|\s*isProtectedPluginManager\(plugin\.manifest\.id\)/);
 const manager=registry.indexOf('options.renderPluginManagerPage ?');
 const extras=registry.indexOf('...(options.extraPlugins ?? []).map');
 assert.ok(manager>=0&&extras>manager,'trusted manager registration must precede untrusted extras');
 const context=source('apps/shell/src/capabilities/CapabilityContext.tsx');
 assert.match(context,/renderPluginManagerPage/);
});


test('P07-R19 manager route is composed by the shared primary-page host',()=>{
 const layout=source('apps/shell/src/layout/ShellLayout.tsx');
 const page=source('apps/shell/src/components/PrimaryPageContent.tsx');
 assert.doesNotMatch(layout,/WorkbenchSectionPage/,'the legacy manager route wrapper must be removed');
 assert.match(layout,/PrimaryPageContent/);
 assert.match(layout,/PluginManagerRecovery/);
 assert.match(layout,/fallback=\{managerRecovery\}/);
 assert.match(page,/kind.*plugins/);
 assert.match(page,/WorkbenchPageFrame/);
 assert.match(page,/PageBoundary/);
});
test('P07-R20 protected primary-page action uses generic recovery-safe copy',()=>{
 const primitives=source('apps/shell/src/components/plugin-catalog/catalog-primitives.tsx');
 assert.match(primitives,/此页面为受保护页面，不能停用/);
});

test('P07-R21 Core manager recovery is available only for the exact trusted owner',()=>{
 const path='apps/shell/src/components/PluginManagerRecovery.tsx';
 assert.ok(existsSync(new URL('../../'+path,import.meta.url)),'P07 Core manager recovery component missing');
 const recovery=source(path),model=source('apps/shell/src/capabilities/plugin-manager-recovery-model.ts');
 assert.ok(model.includes('weavespace.plugin-manager'));
 assert.ok(model.includes('protectedPage===true'),'retry authority must come from trusted Registry metadata');
 assert.ok(recovery.includes('registry.setEnabled(PLUGIN_MANAGER_OWNER,true)'),'retry must use the existing Registry lifecycle');
 assert.ok(recovery.includes('data-plugin-manager-recovery'));
 assert.ok(recovery.includes('onRetry()'));
 const host=source('apps/shell/src/components/PrimaryPageContent.tsx');
 assert.ok(host.includes('WorkbenchPageFrame'));
 assert.ok(host.includes('PageBoundary'));
 const shell=source('apps/shell/src/layout/ShellLayout.tsx');
 assert.equal(shell.includes('WorkbenchSectionPage'),false);
 assert.ok(shell.includes('fallback={managerRecovery}'));
 assert.equal(recovery.includes('setEnabled(PLUGIN_MANAGER_OWNER,false)'),false,'recovery must never stop a plugin');
});
test('P07-R22 missing and spoofed manager remain on the canonical Core route without an automatic loop',()=>{
 const layout=source('apps/shell/src/layout/ShellLayout.tsx');
 assert.match(layout,/findActiveCorePage\(primaryPages,\s*['"]plugins['"]\)/);
 assert.match(layout,/managerPage/);
 assert.match(layout,/managerAttempt/,'render retry must reset the existing page boundary');
 assert.match(layout,/onRetryPluginManager/);
 assert.match(layout,/navKey\s*===\s*['"]plugins['"]/);
 const nav=source('apps/shell/src/capabilities/primary-pages.ts');
 assert.match(nav,/if\(alias===['"]plugins['"]\)return ['"]plugins['"]/);
 assert.doesNotMatch(layout,/useEffect\s*\(\s*\(\)\s*=>\s*dispatch\(\{type:['"]SET_NAV_KEY['"],key:['"]projects['"]\}\)/,'manager failure must not auto-navigate away');
});

test('P07-R23 unified primary-page host keeps manager render faults inside the existing boundary',()=>{
 const page=source('apps/shell/src/components/PrimaryPageContent.tsx');
 assert.ok(page.includes('fallback?:ReactNode'));
 assert.ok(page.includes('PageBoundary'));
 assert.ok(page.includes('fallback'));
 assert.ok(page.includes('throwOnFailure'));
 assert.ok(page.includes('WorkbenchPageFrame'));
 assert.equal(page.includes('PluginManagerRecovery'),false,'the shared host receives Core recovery rather than owning a second recovery implementation');
});
test('P07-R24 retry authority requires the exact protected Registry owner and ignores ACTIVE spoof status',()=>{
 const recovery=source('apps/shell/src/components/PluginManagerRecovery.tsx');
 assert.match(recovery,/getPluginManagerRecoveryAction/);
 assert.match(recovery,/action==='activate'/);
 assert.match(recovery,/registry\.setEnabled\(PLUGIN_MANAGER_OWNER,true\)/);
 assert.match(recovery,/onRetry\(\)/);
 const registry=source('apps/shell/src/capabilities/registry.ts');
 const extras=registry.slice(registry.indexOf('...(options.extraPlugins ?? []).map'));
 assert.doesNotMatch(extras,/primaryPage:/,'extra providers cannot mint trusted page metadata');
});
test('P07-R25 quarantined trusted manager requests activation; active render failure only remounts boundary',()=>{
 const trusted={pluginId:PLUGIN_MANAGER_OWNER,protectedPage:true};
 const spoof={pluginId:PLUGIN_MANAGER_OWNER,protectedPage:false};
 assert.equal(isTrustedPluginManager(trusted),true);
 assert.equal(getPluginManagerRecoveryAction({record:trusted,ready:true,active:false,pending:false}),'activate');
 assert.equal(getPluginManagerRecoveryAction({record:trusted,ready:true,active:true,pending:false}),'render');
 assert.equal(getPluginManagerRecoveryAction({record:undefined,ready:true,active:false,pending:false}),'none');
 assert.equal(getPluginManagerRecoveryAction({record:spoof,ready:true,active:true,pending:false}),'none');
 assert.equal(getPluginManagerRecoveryAction({record:trusted,ready:false,active:false,pending:false}),'none');
 assert.equal(getPluginManagerRecoveryAction({record:trusted,ready:true,active:false,pending:true}),'none');
});

test('P07-R26 missing manager contribution still renders the Core fallback in the shared plugins page frame',()=>{
 const page=source('apps/shell/src/components/PrimaryPageContent.tsx');
 assert.match(page,/page\?:\s*PrimaryPageContribution/);
 assert.match(page,/kind\??:\s*['"]plugins['"]/);
 assert.match(page,/!page/);
 assert.match(page,/fallback/);
 assert.match(page,/kind=/);
});
