/**
 * Pure, read-only hierarchy projection for the plugin catalog.
 *
 * Registry rows establish plugin identity and lifecycle facts. Trusted installed
 * page metadata and the existing P04 projection establish locations. Static
 * declarations are supplied only by the Shell composition root; never accept
 * declarations from a plugin capability payload or a user preference.
 */
export type CatalogPlacementState='declared'|'accepted';
export type CatalogPluginGroup='page'|'global-service'|'unplaced';

export interface CatalogPluginFact {
 readonly pluginId:string;
 readonly status:string;
 readonly capabilities:readonly string[];
 readonly fileExtensions?:readonly string[];
 readonly entrypoints?:Readonly<{host?:string;client?:string}>;
 readonly version?:string;
 readonly apiVersion?:string;
 readonly displayName?:string;
 readonly description?:string;
 readonly requires?:readonly string[];
 readonly requestedPermissions?:readonly string[];
 readonly protectedPage?:boolean;
 readonly errorCode?:string;
 readonly errorMessage?:string;
}
export interface CatalogPageFact {readonly owner:string;readonly id:string;readonly key:string;}
export interface CatalogRegionFact {
 readonly owner:string;readonly pageId:string;readonly pageKey:string;readonly id:string;
 readonly allowedCapabilities:readonly string[];
}
export interface CatalogPlacementDeclaration {
 readonly pluginId:string;readonly contributionLocalId:string;readonly capability:string;
 readonly apiVersion:1;readonly pageKey:string;readonly regionId:string;
}
export interface CatalogAcceptedPlacement {
 readonly pageKey:string;readonly regionId:string;readonly pluginId:string;
 readonly contributionLocalId:string;readonly capability:string;readonly key:string;
}
export interface PluginCatalogProjectionInput {
 readonly plugins:readonly CatalogPluginFact[];
 readonly installedPages:readonly CatalogPageFact[];
 readonly activePages:readonly CatalogPageFact[];
 readonly regions:readonly CatalogRegionFact[];
 readonly projection:{readonly placements:readonly CatalogAcceptedPlacement[]};
 readonly declarations:readonly CatalogPlacementDeclaration[];
}
export interface CatalogPluginLocation {
 readonly pageKey:string;readonly regionId:string;readonly contributionLocalId:string;
 readonly state:CatalogPlacementState;
}
export interface PluginCatalogProjectionRow {
 readonly pluginId:string;readonly conflict:boolean;readonly group:CatalogPluginGroup;
 readonly plugin?:CatalogPluginFact;readonly locations:readonly CatalogPluginLocation[];
 readonly ownedPages:readonly string[];readonly activeOwnedPages:readonly string[];
}
export interface PluginCatalogProjection {
 readonly rows:readonly PluginCatalogProjectionRow[];readonly pluginCount:number;
 readonly activeCount:number;readonly placementCount:number;readonly declaredCount:number;
}

const OWNER=/^[a-z][a-z0-9.-]{2,100}$/;
const LOCAL=/^[a-z][a-z0-9-]{0,47}$/;
const PAGE_KEY=/^plugin:([a-z][a-z0-9.-]{2,100}):([a-z][a-z0-9-]{0,47})$/;
const REGION_CAPABILITIES=new Set(['workspace.side-panel','workspace.bottom-panel']);
function compare(a:string,b:string):number{return a<b?-1:a>b?1:0;}
function strings(values:readonly string[]|undefined):string[]{return Array.isArray(values)?[...values].filter(v=>typeof v==='string').sort(compare):[];}
function pageFact(value:CatalogPageFact):CatalogPageFact|null{
 if(!value||typeof value.owner!=='string'||!OWNER.test(value.owner)||typeof value.id!=='string'||!LOCAL.test(value.id)||
  value.key!=='plugin:'+value.owner+':'+value.id||!PAGE_KEY.test(value.key))return null;
 return value;
}
function indexUniquePages(rows:readonly CatalogPageFact[]):ReadonlyMap<string,CatalogPageFact>{
 const grouped=new Map<string,CatalogPageFact[]>(),result=new Map<string,CatalogPageFact>();
 for(const raw of rows){const row=pageFact(raw);if(!row)continue;const group=grouped.get(row.key)??[];group.push(row);grouped.set(row.key,group);}
 for(const [key,group] of grouped)if(group.length===1)result.set(key,group[0]);
 return result;
}
function pluginFingerprint(row:CatalogPluginFact):string{
 const entrypoints=row.entrypoints??{};
 return JSON.stringify([
  row.status,row.version??'',row.apiVersion??'',strings(row.capabilities),strings(row.fileExtensions),
  typeof entrypoints.host==='string'?entrypoints.host:'',typeof entrypoints.client==='string'?entrypoints.client:'',
  row.displayName??'',row.description??'',strings(row.requires),strings(row.requestedPermissions),
  row.protectedPage===true,row.errorCode??'',row.errorMessage??'',
 ]);
}
function tuple(pageKey:string,regionId:string,pluginId:string,localId:string):string{
 return JSON.stringify([pageKey,regionId,pluginId,localId]);
}
function regionIdentity(pageKey:string,regionId:string):string{return JSON.stringify([pageKey,regionId]);}
function isValidRegion(region:CatalogRegionFact,page:CatalogPageFact):boolean{
 return !!region&&region.pageKey===page.key&&region.owner===page.owner&&region.pageId===page.id&&
  typeof region.id==='string'&&LOCAL.test(region.id)&&Array.isArray(region.allowedCapabilities);
}

/**
 * Project one unique plugin row per pluginId and attach only exact, verified
 * page/region tuples. A location is "accepted" only when it is already accepted
 * by P04; a trusted static declaration is merely "declared".
 */
export function projectPluginCatalog(input:PluginCatalogProjectionInput):PluginCatalogProjection{
 const grouped=new Map<string,CatalogPluginFact[]>();
 for(const plugin of input.plugins){
  if(!plugin||typeof plugin.pluginId!=='string'||!OWNER.test(plugin.pluginId))continue;
  const group=grouped.get(plugin.pluginId)??[];group.push(plugin);grouped.set(plugin.pluginId,group);
 }
 const unique=new Map<string,{plugin?:CatalogPluginFact;conflict:boolean}>();
 for(const [pluginId,rows] of grouped){
  const fingerprints=new Set(rows.map(pluginFingerprint));
  unique.set(pluginId,fingerprints.size===1?{plugin:rows[0],conflict:false}:{conflict:true});
 }
 const installed=indexUniquePages(input.installedPages),activeCandidates=indexUniquePages(input.activePages);
 const active=new Map<string,CatalogPageFact>();
 for(const [key,page] of activeCandidates){const known=installed.get(key);if(known&&known.owner===page.owner&&known.id===page.id)active.set(key,page);}
 const regions=new Map<string,CatalogRegionFact>(),regionConflicts=new Set<string>();
 for(const region of input.regions){
  const page=active.get(region?.pageKey??'');
  if(!page||!isValidRegion(region,page))continue;
  const key=regionIdentity(region.pageKey,region.id);
  if(regions.has(key)){regions.delete(key);regionConflicts.add(key);continue;}
  if(!regionConflicts.has(key))regions.set(key,region);
 }
 const locations=new Map<string,Map<string,CatalogPluginLocation>>();
 const add=(pluginId:string,location:CatalogPluginLocation)=>{
  const byTuple=locations.get(pluginId)??new Map<string,CatalogPluginLocation>();
  const key=tuple(location.pageKey,location.regionId,pluginId,location.contributionLocalId);
  const previous=byTuple.get(key);
  if(!previous||previous.state==='declared'&&location.state==='accepted')byTuple.set(key,Object.freeze(location));
  locations.set(pluginId,byTuple);
 };
 // P04 remains the only capacity/order authority.
 const acceptedCounts=new Map<string,number>();
 for(const placement of input.projection.placements){
  if(!placement||!OWNER.test(placement.pluginId)||!LOCAL.test(placement.contributionLocalId))continue;
  const id=tuple(placement.pageKey,placement.regionId,placement.pluginId,placement.contributionLocalId);
  acceptedCounts.set(id,(acceptedCounts.get(id)??0)+1);
 }
 for(const placement of input.projection.placements){
  if(!placement||!OWNER.test(placement.pluginId)||!LOCAL.test(placement.contributionLocalId))continue;
  const id=tuple(placement.pageKey,placement.regionId,placement.pluginId,placement.contributionLocalId);
  if(acceptedCounts.get(id)!==1)continue;
  const fact=unique.get(placement.pluginId),plugin=fact?.plugin,page=active.get(placement.pageKey),region=regions.get(regionIdentity(placement.pageKey,placement.regionId));
  if(!fact||fact.conflict||!plugin||plugin.status!=='ACTIVE'||!page||!region||
   !REGION_CAPABILITIES.has(placement.capability)||!plugin.capabilities.includes(placement.capability)||
   !region.allowedCapabilities.includes(placement.capability)||placement.key!==id)continue;
  add(placement.pluginId,{pageKey:placement.pageKey,regionId:placement.regionId,contributionLocalId:placement.contributionLocalId,state:'accepted'});
 }
 // Declarations are trusted, static Shell metadata, never runtime plugin payloads.
 const declarationSeen=new Set<string>();
 for(const declaration of input.declarations){
  if(!declaration||declaration.apiVersion!==1||!OWNER.test(declaration.pluginId)||
   !LOCAL.test(declaration.contributionLocalId)||!REGION_CAPABILITIES.has(declaration.capability))continue;
  const id=tuple(declaration.pageKey,declaration.regionId,declaration.pluginId,declaration.contributionLocalId);
  if(declarationSeen.has(id))continue;
  declarationSeen.add(id);
  const fact=unique.get(declaration.pluginId),plugin=fact?.plugin,page=active.get(declaration.pageKey),region=regions.get(regionIdentity(declaration.pageKey,declaration.regionId));
  if(!fact||fact.conflict||!plugin||!page||!region||!plugin.capabilities.includes(declaration.capability)||
   !region.allowedCapabilities.includes(declaration.capability))continue;
  add(declaration.pluginId,{pageKey:declaration.pageKey,regionId:declaration.regionId,contributionLocalId:declaration.contributionLocalId,state:'declared'});
 }
 let activeCount=0,placementCount=0,declaredCount=0;
 const rows:PluginCatalogProjectionRow[]=[];
 for(const [pluginId,fact] of unique){
  const plugin=fact.plugin,items=[...(locations.get(pluginId)?.values()??[])].sort((a,b)=>
   compare(a.pageKey,b.pageKey)||compare(a.regionId,b.regionId)||compare(a.contributionLocalId,b.contributionLocalId)||
   (a.state===b.state?0:a.state==='accepted'?-1:1));
  if(!fact.conflict&&plugin?.status==='ACTIVE')activeCount++;
  placementCount+=items.filter(item=>item.state==='accepted').length;
  declaredCount+=items.filter(item=>item.state==='declared').length;
  const ownedPages=fact.conflict?[]:[...installed.values()].filter(page=>page.owner===pluginId).map(page=>page.key).sort(compare);
  const activeOwnedPages=fact.conflict?[]:[...active.values()].filter(page=>page.owner===pluginId).map(page=>page.key).sort(compare);
  const hasPage=ownedPages.length>0||items.length>0;
  const hostOnly=!!plugin?.entrypoints?.host&&!plugin.entrypoints.client;
  const group:CatalogPluginGroup=hasPage?'page':hostOnly?'global-service':'unplaced';
  rows.push(Object.freeze({pluginId,conflict:fact.conflict,group,...(!fact.conflict&&plugin?{plugin}:{}),locations:Object.freeze(items),ownedPages:Object.freeze(ownedPages),activeOwnedPages:Object.freeze(activeOwnedPages)}));
 }
 rows.sort((a,b)=>compare(a.pluginId,b.pluginId));
 return Object.freeze({rows:Object.freeze(rows),pluginCount:rows.length,activeCount,placementCount,declaredCount});
}
