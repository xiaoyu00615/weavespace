import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import {createPluginRuntime,type PluginRuntime} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';
import {collectPrimaryPages,PRIMARY_PAGE_CAPABILITY as primary} from '../../apps/shell/src/capabilities/primary-pages.ts';
import {parsePageDescriptor} from '../../apps/shell/src/capabilities/primary-page-descriptor.ts';
import {collectSidePanels,resolveSidePanelKey} from '../../apps/shell/src/capabilities/side-panels.ts';
import {collectBottomPanels,resolveBottomPanelKey} from '../../apps/shell/src/capabilities/bottom-panels.ts';
import {collectSettingsPages,resolveSettingsKey} from '../../apps/shell/src/capabilities/settings-pages.ts';
import {projectNavigationItems} from '../../apps/shell/src/navigation/navigation-model.ts';
import {INITIAL_STATE} from '../../apps/shell/src/state/workspace-reducer.ts';
import {serializeWorkspace,encodeSnapshot} from '../../apps/shell/src/state/workspace-persistence.ts';

const region='workspace.page-region';
const side='workspace.side-panel';
const bottom='workspace.bottom-panel';
const settings='workspace.settings-page';
type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
type Page=ReturnType<typeof collectPrimaryPages>[number];
type Role='side-dock'|'bottom-dock';
type Allowed='workspace.side-panel'|'workspace.bottom-panel';
type RegionDescriptor={readonly id:string;readonly role:Role;readonly layout:'tabs';readonly order:number;readonly capacity:number;readonly allowedCapabilities:readonly Allowed[]};
type RegionCapability={readonly apiVersion:1;readonly pageId:string;readonly regions:readonly RegionDescriptor[]};
type RegionRow=RegionDescriptor&{readonly owner:string;readonly pageId:string;readonly pageKey:string};
type Placement={readonly pageKey:string;readonly regionId:string;readonly order?:number};
type Panel={readonly owner:string;readonly key:string;readonly id:string;readonly order:number;readonly placements?:readonly Placement[]};
type Projected={readonly pageKey:string;readonly regionId:string;readonly pluginId:string;readonly contributionLocalId:string;readonly capability:Allowed;readonly order:number};
type Rejected={readonly pluginId:string;readonly contributionLocalId:string;readonly pageKey:string;readonly regionId:string;readonly reason:string};
type Projection={readonly placements:readonly Projected[];readonly rejected:readonly Rejected[]};
type RegionApi={
 PAGE_REGION_CAPABILITY:string;
 PAGE_REGION_LIMITS:{readonly perPage:number;readonly sideDock:number;readonly bottomDock:number;readonly placementsPerContribution:number};
 parsePageRegionCapability(value:unknown,expectedPageId:string):RegionCapability|null;
 collectPageRegions(runtime:RuntimePort,pages:readonly Page[]):readonly RegionRow[];
 projectPageRegionPlacements(regions:readonly RegionRow[],sidePanels:readonly Panel[],bottomPanels:readonly Panel[]):Projection;
};
const moduleUrl=new URL('../../apps/shell/src/capabilities/page-regions.ts',import.meta.url);
async function api():Promise<RegionApi>{
 assert.ok(existsSync(moduleUrl),'P04 candidate apps/shell/src/capabilities/page-regions.ts is not implemented yet');
 const loaded=await import(moduleUrl.href);
 assert.equal(typeof loaded.collectPageRegions,'function','P04 exact-owner region collector is missing');
 assert.equal(typeof loaded.projectPageRegionPlacements,'function','P04 deterministic placement projector is missing');
 return loaded as RegionApi;
}
const manifest=(id:string,provides:string[]):PluginManifest=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides,requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.tsx'}});
const pageValue=(id='page',title=id)=>({id,title,position:'bottom' as const,order:0,apiVersion:1 as const,render:()=>id});
const descriptor=(id='side',role:Role='side-dock',order=0,capacity=4,allowed:readonly Allowed[]=[role==='side-dock'?side:bottom] as Allowed[])=>({id,role,layout:'tabs' as const,order,capacity,allowedCapabilities:allowed});
const regionValue=(pageId='page',regions:readonly RegionDescriptor[]=[descriptor()])=>({apiVersion:1 as const,pageId,regions});
const placement=(pageKey='plugin:example.page:page',regionId='side',order=0):Placement=>({pageKey,regionId,order});
const panelValue=(id='panel',order=0,placements?:unknown)=>({id,title:id,order,apiVersion:1,render:()=>id,...(placements===undefined?{}:{placements})});
async function add(r:PluginRuntime,id:string,provides:string[],capabilities:Record<string,unknown>,active=true){
 assert.equal(r.register(manifest(id,provides),{capabilities}).ok,true);
 if(active)assert.equal((await r.activate(id))?.status,'ACTIVE');
}
async function addPage(r:PluginRuntime,owner='example.page',id='page',regions:unknown=regionValue(id)){
 await add(r,owner,[primary,region],{[primary]:pageValue(id),[region]:regions});
}

test('P04-01 legacy primary-page V1 remains valid; region fields stay forbidden on PrimaryPageDescriptor',async()=>{
 const r=createPluginRuntime();
 await add(r,'example.v1',[primary],{[primary]:pageValue()});
 assert.deepEqual(collectPrimaryPages(r).map(p=>p.key),['plugin:example.v1:page']);
 for(const extra of [{regions:[descriptor()]},{regionIds:['side']},{layout:'tabs'},{retention:'forever'}])
  assert.equal(parsePageDescriptor({...pageValue(),...extra},true),null);
});

test('P04-02 page regions require the same exact ACTIVE primary-page owner and matching pageId',async()=>{
 const r=createPluginRuntime();
 await addPage(r,'example.page','page',regionValue('page'));
 await add(r,'example.orphan',[region],{[region]:regionValue('page')});
 await add(r,'example.mismatch',[primary,region],{[primary]:pageValue('other'),[region]:regionValue('page')});
 const d=await api(),pages=collectPrimaryPages(r),rows=d.collectPageRegions(r,pages);
 assert.deepEqual(rows.map(x=>[x.owner,x.pageId,x.pageKey,x.id]),[['example.page','page','plugin:example.page:page','side']]);
 const providers=r.providersOf(region),other=r.providersOf(region).find(x=>x.pluginId==='example.orphan')!;
 const forged:RuntimePort={providersOf:()=>providers.filter(x=>x.pluginId==='example.page'),resolveCapability:()=>({ok:true,capability:region,provider:other,value:regionValue('page')}) as never};
 assert.deepEqual(d.collectPageRegions(forged,pages),[],'resolver fallback/other owner must never be borrowed');
});

test('P04-03 region parser accepts bounded own data only and never invokes accessors',async()=>{
 const d=await api(),valid=regionValue();
 assert.equal(d.PAGE_REGION_CAPABILITY,region);
 assert.equal(d.parsePageRegionCapability(valid,'page')?.regions.length,1);
 let reads=0,arrayReads=0;
 const accessor=Object.defineProperty({...valid},'pageId',{get(){reads++;return 'page';},enumerable:true});
 const accessorArray=Object.defineProperty([descriptor()],'0',{get(){arrayReads++;return descriptor();},enumerable:true});
 const customArray=Object.setPrototypeOf([descriptor()],Object.create(null));
 const sparseArray=Array(1) as unknown as readonly RegionDescriptor[];
 const invalid=[
  null,[],{...valid,apiVersion:2},{...valid,extra:true},{...valid,pageId:'other'},
  Object.assign(Object.create({inherited:true}),valid),
  regionValue('page',[descriptor('bad id')]),
  regionValue('page',[descriptor('side','side-dock',101)]),
  regionValue('page',[descriptor('side','side-dock',0,33)]),
  regionValue('page',[descriptor('side','side-dock',0,0)]),
  regionValue('page',[descriptor('side','side-dock',0,4,[side,bottom])]),
  regionValue('page',customArray),regionValue('page',sparseArray),regionValue('page',accessorArray),
  accessor,
 ];
 for(const value of invalid)assert.equal(d.parsePageRegionCapability(value,'page'),null);
 assert.equal(reads,0,'validation must inspect property descriptors without executing accessors');
 assert.equal(arrayReads,0,'array accessor elements must never be evaluated');
});

test('P04-04 role/layout/capability matrix and capacity ceilings are exact',async()=>{
 const d=await api();
 assert.deepEqual(d.PAGE_REGION_LIMITS,{perPage:2,sideDock:32,bottomDock:4,placementsPerContribution:8});
 assert.ok(d.parsePageRegionCapability(regionValue('page',[descriptor('right','side-dock',0,32,[side])]),'page'));
 assert.ok(d.parsePageRegionCapability(regionValue('page',[descriptor('bottom','bottom-dock',0,4,[bottom])]),'page'));
 for(const bad of [
  descriptor('right','side-dock',0,4,[bottom]),
  descriptor('bottom','bottom-dock',0,4,[side]),
  descriptor('right','side-dock',0,4,[settings as unknown as Allowed]),
  descriptor('right','side-dock',0,4,[side,side]),
  {...descriptor('right','side-dock',0,4,[side]),layout:'stack'} as unknown as RegionDescriptor,
  descriptor('right','side-dock',0,33,[side]),
  descriptor('bottom','bottom-dock',0,5,[bottom]),
 ])assert.equal(d.parsePageRegionCapability(regionValue('page',[bad]),'page'),null);
});

test('P04-05 duplicate region ID or duplicate role invalidates only that page',async()=>{
 const d=await api(),r=createPluginRuntime();
 await addPage(r,'example.bad','bad',regionValue('bad',[descriptor('same'),descriptor('same','bottom-dock')]));
 await addPage(r,'example.role','role',regionValue('role',[descriptor('one'),descriptor('two')]));
 await addPage(r,'example.good','good',regionValue('good',[descriptor('right')]));
 const rows=d.collectPageRegions(r,collectPrimaryPages(r));
 assert.deepEqual(rows.map(x=>x.owner),['example.good']);
});

test('P04-06 placement uses canonical page identity; hiding a nav entry does not deactivate its page',async()=>{
 const d=await api(),r=createPluginRuntime(),owner='weavespace.trash-page';
 await addPage(r,owner,'trash',regionValue('trash'));
 const pages=collectPrimaryPages(r,[{owner,descriptor:{id:'trash',title:'trash',position:'bottom',order:0,apiVersion:1}}]);
 assert.equal(pages[0].navKey,'trash');
 const rows=d.collectPageRegions(r,pages);
 const nav=projectNavigationItems(pages,pages,[{key:'trash',position:'top',hidden:true}]);
 assert.equal(nav.find(row=>row.key==='trash')?.visible,false,'navigation hidden state remains a presentation preference');
 assert.equal(rows.length,1,'a hidden navigation entry remains an active page capability');
 assert.equal(rows[0].pageKey,'plugin:weavespace.trash-page:trash');
 await add(r,'example.alias',[side],{[side]:panelValue('alias',0,[placement('trash','side')])});
 await add(r,'example.unknown',[side],{[side]:panelValue('unknown',0,[placement('plugin:unknown.page:page','side')])});
 await add(r,'example.feature',[side],{[side]:panelValue('panel',0,[placement('plugin:weavespace.trash-page:trash','side')])});
 const projected=d.projectPageRegionPlacements(rows,collectSidePanels(r),[]);
 assert.deepEqual(projected.placements.map(x=>x.pageKey),['plugin:weavespace.trash-page:trash']);
 assert.equal(projected.rejected.length,2);
});

test('P04-07 only allowlisted side/bottom contributions enter matching region roles',async()=>{
 const d=await api(),r=createPluginRuntime();
 await addPage(r);
 const rows=d.collectPageRegions(r,collectPrimaryPages(r));
 const invalidSide=descriptor('bad-side','side-dock',0,4,[settings as unknown as Allowed]);
 const invalidBottom=descriptor('bad-bottom','bottom-dock',0,4,[side]);
 assert.equal(d.parsePageRegionCapability(regionValue('page',[invalidSide]),'page'),null);
 assert.equal(d.parsePageRegionCapability(regionValue('page',[invalidBottom]),'page'),null);
 const valid=d.projectPageRegionPlacements(rows,[
  {owner:'example.feature',key:'example.feature:panel',id:'panel',order:0,placements:[placement()]},
 ],[]);
 assert.equal(valid.placements.length,1,'a genuine side-panel can be projected when its region allows it');
});

test('P04-08 contribution owner/id are derived from the real Runtime provider, not payload fields',async()=>{
 const d=await api(),r=createPluginRuntime();
 await addPage(r);
 await add(r,'example.feature',[side],{[side]:{...panelValue('panel',0,[{...placement(),owner:'example.spoof',pluginId:'example.spoof'}]),owner:'example.spoof',pluginId:'example.spoof'}});
 await add(r,'example.duplicate',[side],{[side]:panelValue('duplicate',0,[placement(),placement()])});
 await add(r,'example.badorder',[side],{[side]:panelValue('badorder',0,[{...placement(),order:101}])});
 await add(r,'example.toomany',[side],{[side]:panelValue('toomany',0,Array.from({length:9},(_,i)=>placement('plugin:example.page:page','region-'+i,i)))});
 const panels=collectSidePanels(r);
 const feature=panels.find(panel=>panel.owner==='example.feature');
 assert.equal(feature?.owner,'example.feature');
 assert.equal(feature?.id,'panel');
 const result=d.projectPageRegionPlacements(d.collectPageRegions(r,collectPrimaryPages(r)),panels,[]);
 assert.equal(result.placements.length,0,'forged owner, duplicate tuple, invalid order and >8 placements fail closed');
 assert.equal(result.rejected.length,4);
 assert.equal(feature?.owner,'example.feature','provider identity remains Runtime-derived despite spoofed payload fields');
});

test('P04-09 deterministic bounded capacity: side 32, bottom region cap 2 within the 4-panel host ceiling',async()=>{
 const d=await api(),r=createPluginRuntime();
 await addPage(r,'example.page','page',regionValue('page',[
  descriptor('side','side-dock',0,32,[side]),descriptor('bottom','bottom-dock',1,2,[bottom]),
 ]));
 for(let i=0;i<35;i++){
  const id='example.feature'+String(i).padStart(2,'0');
  await add(r,id,[side],{[side]:panelValue('panel',0,[placement('plugin:example.page:page','side',0)])});
 }
 for(let i=0;i<4;i++){
  const id='example.tool'+String(i).padStart(2,'0');
  await add(r,id,[bottom],{[bottom]:panelValue('tool',0,[placement('plugin:example.page:page','bottom',0)])});
 }
 const result=d.projectPageRegionPlacements(d.collectPageRegions(r,collectPrimaryPages(r)),collectSidePanels(r),collectBottomPanels(r));
 assert.equal(result.placements.filter(x=>x.regionId==='side').length,32);
 assert.equal(result.placements.filter(x=>x.regionId==='bottom').length,2);
 assert.equal(result.rejected.filter(x=>x.reason==='capacity-exceeded').length,5);
 assert.deepEqual(result.placements.filter(x=>x.regionId==='side').slice(0,3).map(x=>x.pluginId),['example.feature00','example.feature01','example.feature02']);
});

test('P04-15 bottom region capacity applies after target selection and effective placement order, never the legacy global cap',async()=>{
 const d=await api(),r=createPluginRuntime();
 await addPage(r,'example.page','page',regionValue('page',[descriptor('bottom','bottom-dock',0,4,[bottom])]));
 await addPage(r,'example.second','page',regionValue('page',[descriptor('bottom','bottom-dock',0,4,[bottom])]));
 for(let i=0;i<6;i++){
  const id='example.tool'+String(i).padStart(2,'0');
  const target=i===5?'plugin:example.second:page':'plugin:example.page:page';
  await add(r,id,[bottom],{[bottom]:panelValue('tool',i,[placement(target,'bottom',i===4?-10:i)])});
 }
 const legacy=collectBottomPanels(r);
 assert.deepEqual(legacy.map(p=>p.owner),['example.tool00','example.tool01','example.tool02','example.tool03']);
 const collectForScope=collectBottomPanels as (runtime:RuntimePort,scope:'page-region')=>ReturnType<typeof collectBottomPanels>;
 const candidates=collectForScope(r,'page-region');
 const result=d.projectPageRegionPlacements(d.collectPageRegions(r,collectPrimaryPages(r)),[],candidates);
 assert.deepEqual(result.placements.filter(p=>p.pageKey==='plugin:example.page:page').map(p=>p.pluginId),
  ['example.tool04','example.tool00','example.tool01','example.tool02']);
 assert.deepEqual(result.placements.filter(p=>p.pageKey==='plugin:example.second:page').map(p=>p.pluginId),['example.tool05']);
 assert.deepEqual(result.rejected.map(p=>[p.pluginId,p.reason]),[['example.tool03','capacity-exceeded']]);
 assert.equal(candidates.length,6);
});

test('P04-10 missing placements preserves legacy Dock; [] opts out; explicit placements target only one region',async()=>{
 const d=await api(),r=createPluginRuntime();
 await addPage(r);
 await add(r,'example.legacy',[side],{[side]:panelValue('legacy')});
 await add(r,'example.optout',[side],{[side]:panelValue('optout',1,[])});
 await add(r,'example.explicit',[side],{[side]:panelValue('explicit',2,[placement()])});
 await add(r,'example.dual',['workspace.context-panel',side],{
  'workspace.context-panel':panelValue('old'),[side]:panelValue('native',3,[placement()]),
 });
 const panels=collectSidePanels(r);
 assert.deepEqual(panels.map(x=>[x.owner,x.source]),[
  ['example.legacy','native'],['example.optout','native'],['example.explicit','native'],['example.dual','native'],
 ]);
 const result=d.projectPageRegionPlacements(d.collectPageRegions(r,collectPrimaryPages(r)),panels,[]);
 assert.deepEqual(result.placements.map(x=>x.pluginId),['example.dual','example.explicit']);
 assert.ok(panels.some(x=>x.owner==='example.legacy'),'legacy Dock contribution remains available');
});

test('P04-11 discovery never renders or activates; only existing owner render boundary executes content',async()=>{
 const d=await api(),r=createPluginRuntime();let pageRenders=0,panelRenders=0;
 await add(r,'example.page',[primary,region],{
  [primary]:{...pageValue(),render(){pageRenders++;return 'page';}},
  [region]:regionValue(),
 });
 await add(r,'example.feature',[side],{[side]:{...panelValue(),render(){panelRenders++;return 'panel';}}});
 await add(r,'example.inactive',[region],{[region]:regionValue()},false);
 const before=r.status('example.inactive')?.status;
 const pages=collectPrimaryPages(r),regions=d.collectPageRegions(r,pages),panels=collectSidePanels(r);
 d.projectPageRegionPlacements(regions,panels,[]);
 assert.equal(pageRenders,0);assert.equal(panelRenders,0);
 assert.equal(r.status('example.inactive')?.status,before);
});

test('P04-12 page-owner and feature-owner lifecycle stay independent; dirty stop remains authoritative',async()=>{
 const d=await api();let featureDirty=true;
 const r=createPluginRuntime({hasDirtyState:id=>id==='example.feature'&&featureDirty});
 await addPage(r);
 await add(r,'example.feature',[side],{[side]:panelValue('panel',0,[placement()])});
 assert.equal(d.projectPageRegionPlacements(d.collectPageRegions(r,collectPrimaryPages(r)),collectSidePanels(r),[]).placements.length,1);
 assert.equal((await r.deactivate('example.page')).ok,true);
 assert.equal(r.status('example.feature')?.status,'ACTIVE');
 assert.equal(d.collectPageRegions(r,collectPrimaryPages(r)).length,0);
 assert.equal((await r.activate('example.page'))?.status,'ACTIVE');
 assert.equal(d.projectPageRegionPlacements(d.collectPageRegions(r,collectPrimaryPages(r)),collectSidePanels(r),[]).placements.length,1);
 assert.equal((await r.deactivate('example.feature')).ok,false,'dirty owner cannot be stopped through region projection');
 featureDirty=false;
 assert.equal((await r.deactivate('example.feature')).ok,true);
 assert.equal(r.status('example.page')?.status,'ACTIVE');
});

test('P04-13 settings stay bound to exact SideDock panelId; Dock selection and focus identities remain unchanged',async()=>{
 const d=await api(),r=createPluginRuntime();
 await add(r,'example.settings',[side,settings],{
  [side]:panelValue('panel'),
  [settings]:{apiVersion:1,panelId:'panel',render:()=> 'settings'},
 });
 const panels=collectSidePanels(r),entries=collectSettingsPages(r,panels);
 assert.deepEqual(entries.map(x=>[x.key,x.status]),[['example.settings:panel','ready']]);
 assert.equal(resolveSidePanelKey(panels,'example.settings:panel'),'example.settings:panel');
 assert.equal(resolveSettingsKey(entries,'example.settings:panel'),'example.settings:panel');
 assert.equal(resolveBottomPanelKey([],null),null);
 assert.equal(d.parsePageRegionCapability(regionValue('page',[descriptor('side','side-dock',0,4,[settings as unknown as Allowed])]),'page'),null);
});

test('P04-14 region metadata creates no workspace snapshot or Host/permission side effect',async()=>{
 const d=await api(),r=createPluginRuntime();await addPage(r);
 const pages=collectPrimaryPages(r),regions=d.collectPageRegions(r,pages);
 d.projectPageRegionPlacements(regions,[],[]);
 const workspaceKey='a'.repeat(16)+'0123456789abcdef';
 const state={...INITIAL_STATE,mode:'live' as const,workspaceMode:'multi' as const,workspaceKey};
 const options={workspaceKey,now:()=>new Date('2026-12-16T00:00:00Z')};
 const snapshot=serializeWorkspace(state,options);
 assert.ok(snapshot);
 assert.equal(encodeSnapshot(snapshot),encodeSnapshot(serializeWorkspace(state,options)!));
 assert.deepEqual(r.status('example.page')?.requestedPermissions,[]);
});
