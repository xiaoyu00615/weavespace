import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPluginRuntime,type PluginRuntime,type PluginModule} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import type {PageRegionPlacement} from '../../packages/contracts/page-regions.ts';
import {collectPrimaryPages,findActiveCorePage,PRIMARY_PAGE_CAPABILITY as primary} from '../../apps/shell/src/capabilities/primary-pages.ts';
import {collectPageRegions,projectPageRegionPlacements,type PageRegionContribution,type PageRegionProjection} from '../../apps/shell/src/capabilities/page-regions.ts';
import {collectSidePanels,resolveSidePanelKey,type SidePanelContribution} from '../../apps/shell/src/capabilities/side-panels.ts';
import {collectBottomPanels,resolveBottomPanelKey,type BottomPanelContribution} from '../../apps/shell/src/capabilities/bottom-panels.ts';
import {collectSettingsPages} from '../../apps/shell/src/capabilities/settings-pages.ts';
import {readBottomDockPreference,writeBottomDockPreference} from '../../apps/shell/src/preferences/workbench-preferences.ts';

const owner='weavespace.project-workbench',pageKey='plugin:weavespace.project-workbench:projects';
const side='workspace.side-panel',bottom='workspace.bottom-panel',region='workspace.page-region',context='workspace.context-panel',settings='workspace.settings-page';
const descriptor:PrimaryPageDescriptor={id:'projects',title:'项目',position:'top',order:0,apiVersion:1};
const declaration={apiVersion:1,pageId:'projects',regions:[
 {id:'side-dock',role:'side-dock',layout:'tabs',order:0,capacity:32,allowedCapabilities:[side]},
 {id:'bottom-dock',role:'bottom-dock',layout:'tabs',order:10,capacity:4,allowedCapabilities:[bottom]},
]};
const target=(regionId='side-dock',key=pageKey,order?:number):PageRegionPlacement=>({pageKey:key,regionId,...(order===undefined?{}:{order})});
const manifest=(id:string,provides:string[]):PluginManifest=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides,requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}});
const panel=(id:string,order=0,placements?:unknown)=>({id,title:id,order,apiVersion:1,render:()=>id,...(placements===undefined?{}:{placements})});
async function add(r:PluginRuntime,id:string,capabilities:Record<string,unknown>,active=true){
 assert.equal(r.register(manifest(id,Object.keys(capabilities)),{capabilities}).ok,true);
 if(active)assert.equal((await r.activate(id))?.status,'ACTIVE');
}
async function fixture(){
 const r=createPluginRuntime();let renders=0;
 await add(r,owner,{[primary]:{...descriptor,render(){renders++;return null;}},[region]:declaration});
 const pages=()=>collectPrimaryPages(r,[{owner,descriptor}]);
 return {r,pages,regions:()=>collectPageRegions(r,pages()),renders:()=>renders};
}
type Page=ReturnType<typeof collectPrimaryPages>[number];
type Binding<T>={readonly region:PageRegionContribution|null;readonly panels:readonly (T&{readonly instanceKey:string})[]};
type Snapshot={readonly side:Binding<SidePanelContribution>;readonly bottom:Binding<BottomPanelContribution>;readonly projection:PageRegionProjection};
type Project=(pages:readonly Page[],regions:readonly PageRegionContribution[],side:readonly SidePanelContribution[],bottom:readonly BottomPanelContribution[])=>Snapshot;
async function api():Promise<Project>{
 const url=new URL('../../apps/shell/src/capabilities/workbench-region-panels.ts',import.meta.url);
 assert.ok(existsSync(url),'06B compatibility assembly is not implemented');
 const loaded=await import(url.href) as {projectWorkbenchRegionPanels:Project};
 assert.equal(typeof loaded.projectWorkbenchRegionPanels,'function');
 return loaded.projectWorkbenchRegionPanels;
}
const read=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
const keys=(rows:readonly {key:string}[])=>rows.map(p=>p.key);
const tuple=(regionId:string,pluginId:string,id:string)=>JSON.stringify([pageKey,regionId,pluginId,id]);
async function snapshot(f:Awaited<ReturnType<typeof fixture>>){
 return (await api())(f.pages(),f.regions(),collectSidePanels(f.r),collectBottomPanels(f.r,'page-region'));
}

test('P06B-R01 real protected workbench declares exact two regions without executing render',async()=>{
 const actual=JSON.parse(read('plugins/project-workbench/manifest.json')) as PluginManifest;
 assert.deepEqual(actual.provides,[primary,region]);
 const url=new URL('../../plugins/project-workbench/client.ts',import.meta.url);
 const factory=await import(url.href) as {createProjectWorkbenchClientModule:(render:()=>unknown)=>PluginModule};
 const r=createPluginRuntime();let renders=0;
 assert.equal(r.register(actual,factory.createProjectWorkbenchClientModule(()=>{renders++;return null;})).ok,true);
 assert.equal((await r.activate(owner))?.status,'ACTIVE');
 const pages=collectPrimaryPages(r,[{owner,descriptor}]);assert.equal(findActiveCorePage(pages,'projects')?.key,pageKey);
 const rows=collectPageRegions(r,pages);
 assert.deepEqual(rows.map(({owner:actualOwner,pageId,pageKey:actualKey,...d})=>{assert.equal(actualOwner,owner);assert.equal(pageId,'projects');assert.equal(actualKey,pageKey);return d;}),declaration.regions);
 assert.equal(renders,0);
});
test('P06B-R02 real P04 collector and projector remain nonexecuting and explicit only',async()=>{
 const f=await fixture();await add(f.r,'example.legacy',{[side]:panel('legacy')});
 await add(f.r,'example.explicit',{[side]:panel('explicit',1,[target()])});
 assert.equal(f.regions().length,2);
 const result=projectPageRegionPlacements(f.regions(),collectSidePanels(f.r),[]);
 assert.deepEqual(result.placements.map(p=>p.pluginId),['example.explicit']);assert.equal(f.renders(),0);
});
test('P06B-R03 compatible missing placement and native preference; empty/invalid/foreign never fallback',async()=>{
 const f=await fixture();
 await add(f.r,'example.legacy',{[context]:panel('legacy')});
 await add(f.r,'example.dual',{[context]:panel('old'),[side]:panel('native',1)});
 await add(f.r,'example.explicit',{[side]:panel('explicit',2,[target()])});
 await add(f.r,'example.empty',{[side]:panel('empty',3,[])});
 await add(f.r,'example.invalid',{[side]:panel('invalid',4,[{pageKey:'projects',regionId:'side-dock'}])});
 await add(f.r,'example.foreign',{[side]:panel('foreign',5,[target('side','plugin:example.other:page')])});
 await add(f.r,'example.wrong-role',{[side]:panel('wrong',6,[target('bottom-dock')])});
 await add(f.r,'example.legacy-invalid',{[context]:panel('bad',7,[target()])});
 const before=collectSidePanels(f.r);
 const result=await snapshot(f);
 assert.deepEqual(keys(result.side.panels),['example.legacy:legacy','example.dual:native','example.explicit:explicit']);
 assert.deepEqual(result.side.panels.map(p=>p.instanceKey),[tuple('side-dock','example.legacy','legacy'),tuple('side-dock','example.dual','native'),tuple('side-dock','example.explicit','explicit')]);
 assert.ok(result.projection.rejected.some(p=>p.pluginId==='example.invalid'&&p.reason==='invalid-placement'));
 assert.ok(result.projection.rejected.some(p=>p.pluginId==='example.foreign'&&p.reason==='unknown-page'));
 assert.ok(result.projection.rejected.some(p=>p.pluginId==='example.wrong-role'&&p.reason==='capability-not-allowed'));
 assert.equal(before.find(p=>p.owner==='example.legacy')?.placements,undefined);
 assert.equal(f.renders(),0);
});
test('P06B-R04 full bottom candidate collection, mixed capacity and explicit override ordering',async()=>{
 const f=await fixture();
 for(let i=0;i<6;i++)await add(f.r,'example.bottom'+i,{[bottom]:panel('status',i,i===5?[target('bottom-dock',pageKey,-10)]:undefined)});
 for(let i=0;i<34;i++)await add(f.r,'example.side'+String(i).padStart(2,'0'),{[side]:panel('panel',0,i===33?[target('side-dock',pageKey,-10)]:undefined)});
 const result=await snapshot(f);
 assert.deepEqual(keys(result.bottom.panels),['example.bottom5:status','example.bottom0:status','example.bottom1:status','example.bottom2:status']);
 assert.equal(result.side.panels.length,32);assert.equal(result.side.panels[0].key,'example.side33:panel');
 assert.equal(result.projection.rejected.filter(p=>p.reason==='capacity-exceeded').length,4);
 assert.equal(new Set(result.side.panels.map(p=>p.instanceKey)).size,32);
 assert.equal(result.bottom.panels[0].order,-10);
});
test('P06B-R05 untrusted reserved owner and missing/duplicate region cannot grant workbench placement',async()=>{
 const f=await fixture();await add(f.r,'example.legacy',{[side]:panel('legacy')});await add(f.r,'example.explicit',{[side]:panel('explicit',1,[target()])});
 const project=await api(),sources=collectSidePanels(f.r),rows=f.regions();
 const spoof=collectPrimaryPages(f.r);
 for(const result of [project(spoof,collectPageRegions(f.r,spoof),sources,[]),project([],rows,sources,[]),project(f.pages(),[],sources,[]),project(f.pages(),[...rows,rows[0]],sources,[])]){
  assert.equal(result.side.region,null);assert.deepEqual(result.side.panels,[]);
  assert.equal(result.projection.placements.some(p=>p.pageKey===pageKey&&p.regionId==='side-dock'),false);
 }
});
test('P06B-R06 other active page placement remains independent, exact source renderer and persisted key preserved',async()=>{
 const f=await fixture(),other='plugin:example.other:page';
 await add(f.r,'example.other',{[primary]:{id:'page',title:'Other',position:'top',order:0,apiVersion:1,render:()=>null},[region]:{apiVersion:1,pageId:'page',regions:[{...declaration.regions[0],id:'other-side',capacity:1}]}});
 let calls=0;
 const render=()=>{calls++;return 'original';};
 await add(f.r,'example.both',{[side]:{...panel('shared',0,[target(),target('other-side',other)]),render}});
 await add(f.r,'example.only-other',{[side]:panel('external',5,[target('other-side',other)])});
 const sources=collectSidePanels(f.r),result=(await api())(f.pages(),f.regions(),sources,[]);
 assert.deepEqual(keys(result.side.panels),['example.both:shared']);
 assert.equal(result.side.panels[0].render,render);assert.equal(calls,0);
 assert.equal(result.projection.placements.filter(p=>p.pluginId==='example.both').length,2);
 assert.equal(result.projection.rejected.filter(p=>p.pluginId==='example.only-other'&&p.reason==='capacity-exceeded').length,1);
 assert.equal(resolveSidePanelKey(result.side.panels,'example.both:shared'),'example.both:shared');
 assert.equal(result.side.panels[0].instanceKey,tuple('side-dock','example.both','shared'));
});
test('P06B-R07 duplicate source is fail closed, not first renderer wins',async()=>{
 const f=await fixture();await add(f.r,'example.dupe',{[side]:panel('panel',0,[target()])});
 const sources=collectSidePanels(f.r);
 const result=(await api())(f.pages(),f.regions(),[sources[0],{...sources[0],render:()=> 'wrong'}],[]);
 assert.deepEqual(result.side.panels,[]);
 assert.equal(result.projection.placements.some(p=>p.pluginId==='example.dupe'),false);
 assert.ok(result.projection.rejected.some(p=>p.pluginId==='example.dupe'));
});
test('P06B-R08 settings follows actual projected order and exact panel identity; disable withdraws',async()=>{
 const f=await fixture();
 await add(f.r,'example.first',{[side]:panel('first',0)});
 await add(f.r,'example.settings',{[side]:panel('config',10,[target('side-dock',pageKey,-1)]),[settings]:{apiVersion:1,panelId:'config',render:()=>null}});
 const result=await snapshot(f),entries=collectSettingsPages(f.r,result.side.panels);
 assert.deepEqual(entries.map(p=>[p.key,p.status]),[['example.settings:config','ready'],['example.first:first','empty']]);
 assert.equal((await f.r.deactivate('example.settings')).ok,true);
 const next=await snapshot(f);assert.deepEqual(keys(next.side.panels),['example.first:first']);
});
test('P06B-R09 old bottom preference bytes and selection remain unchanged',()=>{
 const map=new Map<string,string>();const storage={getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);}};
 const pref={expanded:true,selectedKey:'weavespace.dock-status:workspace-status'};
 assert.equal(writeBottomDockPreference(storage,pref),true);
 const bytes=[...map];assert.deepEqual(readBottomDockPreference(storage),pref);
 assert.equal(resolveBottomPanelKey([{key:pref.selectedKey}],pref.selectedKey),pref.selectedKey);
 assert.deepEqual([...map],bytes);
});
test('P06B-R10 real workbench binds both Docks to one region snapshot; legacy hooks cannot bypass bound empty list',()=>{
 const page=read('apps/shell/src/layout/ProjectWorkbenchPage.tsx'),registry=read('apps/shell/src/capabilities/registry.ts');
 const s=read('apps/shell/src/components/side-dock/SideDock.tsx'),b=read('apps/shell/src/components/dock/BottomDock.tsx');
 assert.equal((page.match(/useWorkbenchRegionPanels\(/g)||[]).length,1,'workbench must acquire one region snapshot');
 assert.match(page,/<SideDock\b[^>]*regionBinding=/s);assert.match(page,/<BottomDock\b[^>]*regionBinding=/s);
 assert.match(registry,/workbenchRegionPanels\(\)/);assert.match(s,/data-page-region/);assert.match(b,/data-page-region/);
 assert.match(s,/instanceKey/);assert.match(b,/instanceKey/);
});
