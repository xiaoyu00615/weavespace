import {
  PAGE_REGION_CAPABILITY,
  PAGE_REGION_LIMITS,
  type PageRegionAllowedCapability,
  type PageRegionCapability,
  type PageRegionDescriptor,
  type PageRegionPlacement,
} from '../../../../packages/contracts/page-regions.ts';
import type {PluginRuntime} from '../../../../packages/plugin-runtime/index.ts';
import type {PrimaryPageContribution} from './primary-pages.ts';
import {validPageOwner} from './primary-page-descriptor.ts';

export {PAGE_REGION_CAPABILITY, PAGE_REGION_LIMITS};
type RuntimePort=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
const LOCAL=/^[a-z][a-z0-9-]{0,47}$/;
const PAGE_KEY=/^plugin:([a-z][a-z0-9.-]{2,100}):([a-z][a-z0-9-]{0,47})$/;
const REGION_KEYS=new Set(['id','role','layout','order','capacity','allowedCapabilities']);
const CAPABILITY_KEYS=new Set(['apiVersion','pageId','regions']);
const PLACEMENT_KEYS=new Set(['pageKey','regionId','order']);
const SIDE='workspace.side-panel' as const;
const BOTTOM='workspace.bottom-panel' as const;

export interface PageRegionContribution extends PageRegionDescriptor {
  readonly owner:string;
  readonly pageId:string;
  readonly pageKey:string;
}
export interface PageRegionProjectedPlacement {
  readonly pageKey:string;
  readonly regionId:string;
  readonly pluginId:string;
  readonly contributionLocalId:string;
  readonly capability:PageRegionAllowedCapability;
  readonly order:number;
  readonly key:string;
}
export interface PageRegionRejectedPlacement {
  readonly pluginId:string;
  readonly contributionLocalId:string;
  readonly pageKey:string;
  readonly regionId:string;
  readonly reason:'invalid-contribution'|'invalid-placement'|'unknown-page'|'unknown-region'|'capability-not-allowed'|'duplicate-placement'|'capacity-exceeded';
}
export interface PageRegionProjection {
  readonly placements:readonly PageRegionProjectedPlacement[];
  readonly rejected:readonly PageRegionRejectedPlacement[];
}

function ownData(value:unknown,allowed:ReadonlySet<string>):Record<string,unknown>|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  try{
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&proto!==null)return null;
    const descriptors=Object.getOwnPropertyDescriptors(value);
    const result:Record<string,unknown>={};
    for(const key of Reflect.ownKeys(descriptors)){
      if(typeof key!=='string'||!allowed.has(key))return null;
      const descriptor=descriptors[key];
      if(!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)return null;
      result[key]=descriptor.value;
    }
    return result;
  }catch{return null;}
}
function denseArray(value:unknown,max:number):readonly unknown[]|null{
  if(!Array.isArray(value)||value.length>max)return null;
  try{
    if(Object.getPrototypeOf(value)!==Array.prototype)return null;
    const descriptors=Object.getOwnPropertyDescriptors(value);
    for(const key of Reflect.ownKeys(descriptors)){
      if(key==='length')continue;
      if(typeof key!=='string'||! /^(0|[1-9][0-9]*)$/.test(key))return null;
      const index=Number(key),descriptor=descriptors[key];
      if(index>=value.length||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)return null;
    }
    const result:unknown[]=[];
    for(let i=0;i<value.length;i++){
      const descriptor=descriptors[String(i)];
      if(!descriptor||!Object.hasOwn(descriptor,'value'))return null;
      result.push(descriptor.value);
    }
    return result;
  }catch{return null;}
}
function boundedOrder(value:unknown):value is number{
  return typeof value==='number'&&Number.isInteger(value)&&value>=-100&&value<=100;
}
function regionDescriptor(value:unknown):PageRegionDescriptor|null{
  const row=ownData(value,REGION_KEYS);
  if(!row||typeof row.id!=='string'||!LOCAL.test(row.id)||!boundedOrder(row.order)||row.layout!=='tabs')return null;
  if(row.role!=='side-dock'&&row.role!=='bottom-dock')return null;
  const allowed=denseArray(row.allowedCapabilities,2);
  const expected=row.role==='side-dock'?SIDE:BOTTOM;
  const maximum=row.role==='side-dock'?PAGE_REGION_LIMITS.sideDock:PAGE_REGION_LIMITS.bottomDock;
  if(!allowed||allowed.length!==1||allowed[0]!==expected)return null;
  if(typeof row.capacity!=='number'||!Number.isInteger(row.capacity)||row.capacity<1||row.capacity>maximum)return null;
  return Object.freeze({
    id:row.id,role:row.role,layout:'tabs',order:row.order,capacity:row.capacity,
    allowedCapabilities:Object.freeze([expected]),
  });
}

/** Strict JSON-like parser. Accessors, inherited fields and unknown metadata fail closed. */
export function parsePageRegionCapability(value:unknown,expectedPageId:string):PageRegionCapability|null{
  if(typeof expectedPageId!=='string'||!LOCAL.test(expectedPageId))return null;
  const row=ownData(value,CAPABILITY_KEYS);
  if(!row||row.apiVersion!==1||row.pageId!==expectedPageId)return null;
  const rawRegions=denseArray(row.regions,PAGE_REGION_LIMITS.perPage);
  if(!rawRegions)return null;
  const regions:PageRegionDescriptor[]=[],ids=new Set<string>(),roles=new Set<string>();
  for(const raw of rawRegions){
    const parsed=regionDescriptor(raw);
    if(!parsed||ids.has(parsed.id)||roles.has(parsed.role))return null;
    ids.add(parsed.id);roles.add(parsed.role);regions.push(parsed);
  }
  return Object.freeze({apiVersion:1,pageId:expectedPageId,regions:Object.freeze(regions)});
}

/** Parse at most eight explicit, canonical page/region targets for one contribution. */
export function parsePageRegionPlacements(value:unknown):readonly PageRegionPlacement[]|null{
  const rows=denseArray(value,PAGE_REGION_LIMITS.placementsPerContribution);
  if(!rows)return null;
  const result:PageRegionPlacement[]=[],seen=new Set<string>();
  for(const raw of rows){
    const row=ownData(raw,PLACEMENT_KEYS);
    if(!row||typeof row.pageKey!=='string'||!PAGE_KEY.test(row.pageKey)||typeof row.regionId!=='string'||!LOCAL.test(row.regionId))return null;
    if(Object.hasOwn(row,'order')&&!boundedOrder(row.order))return null;
    const identity=JSON.stringify([row.pageKey,row.regionId]);
    if(seen.has(identity))return null;
    seen.add(identity);
    result.push(Object.freeze({pageKey:row.pageKey,regionId:row.regionId,...(Object.hasOwn(row,'order')?{order:row.order as number}:{})}));
  }
  return Object.freeze(result);
}

/** Collect only a region declaration owned by the exact active primary-page provider. */
export function collectPageRegions(runtime:RuntimePort,pages:readonly PrimaryPageContribution[]):readonly PageRegionContribution[]{
  let providers:ReturnType<PluginRuntime['providersOf']>;
  try{providers=runtime.providersOf(PAGE_REGION_CAPABILITY);}catch{return Object.freeze([]);}
  const counts=new Map<string,number>();
  for(const provider of providers)counts.set(provider.pluginId,(counts.get(provider.pluginId)??0)+1);
  const seenPages=new Set<string>(),regions:PageRegionContribution[]=[];
  for(const page of pages){
    if(!page||!validPageOwner(page.owner)||!LOCAL.test(page.id)||page.key!==`plugin:${page.owner}:${page.id}`||seenPages.has(page.key))continue;
    seenPages.add(page.key);
    const matching=providers.filter(provider=>provider.pluginId===page.owner);
    if(matching.length!==1||counts.get(page.owner)!==1)continue;
    const provider=matching[0];
    if(provider.status!=='ACTIVE'||!provider.capabilities.includes(PAGE_REGION_CAPABILITY))continue;
    try{
      const resolved=runtime.resolveCapability<unknown>(PAGE_REGION_CAPABILITY,{preferPluginId:page.owner});
      if(!resolved.ok||resolved.capability!==PAGE_REGION_CAPABILITY||resolved.provider.pluginId!==page.owner||
        resolved.provider.status!=='ACTIVE'||!resolved.provider.capabilities.includes(PAGE_REGION_CAPABILITY))continue;
      const parsed=parsePageRegionCapability(resolved.value,page.id);
      if(!parsed)continue;
      for(const region of parsed.regions)regions.push(Object.freeze({...region,owner:page.owner,pageId:page.id,pageKey:page.key}));
    }catch{/* A malformed or mismatched owner cannot borrow another page's region. */}
  }
  return Object.freeze(regions.sort((a,b)=>compare(a.pageKey,b.pageKey)||a.order-b.order||compare(a.id,b.id)));
}

type PlacementSource={
  readonly owner:string;
  readonly key:string;
  readonly id:string;
  readonly order:number;
  readonly placements?:readonly PageRegionPlacement[];
  readonly placementError?:boolean;
};
function compare(a:string,b:string):number{return a<b?-1:a>b?1:0;}
function placementIdentity(pageKey:string,regionId:string):string{return JSON.stringify([pageKey,regionId]);}
function tupleIdentity(pageKey:string,regionId:string,pluginId:string,id:string):string{return JSON.stringify([pageKey,regionId,pluginId,id]);}

/** Pure deterministic projection. It never renders, activates or persists a contribution. */
export function projectPageRegionPlacements(
  regions:readonly PageRegionContribution[],
  sidePanels:readonly PlacementSource[],
  bottomPanels:readonly PlacementSource[],
):PageRegionProjection{
  const regionMap=new Map<string,PageRegionContribution>(),pageKeys=new Set<string>();
  for(const region of regions){
    pageKeys.add(region.pageKey);
    regionMap.set(placementIdentity(region.pageKey,region.id),region);
  }
  const candidates:{pageKey:string;regionId:string;pluginId:string;contributionLocalId:string;capability:PageRegionAllowedCapability;order:number;identity:string}[]=[];
  const rejected:PageRegionRejectedPlacement[]=[];
  const collect=(sources:readonly PlacementSource[],capability:PageRegionAllowedCapability)=>{
    for(const source of sources){
      const pluginId=source?.owner,localId=source?.id;
      const base={pluginId:typeof pluginId==='string'?pluginId:'',contributionLocalId:typeof localId==='string'?localId:'',pageKey:'',regionId:''};
      if(!validPageOwner(pluginId)||typeof localId!=='string'||!LOCAL.test(localId)||source.key!==pluginId+':'+localId||!boundedOrder(source.order)){
        rejected.push({...base,reason:'invalid-contribution'});continue;
      }
      if(source.placementError){rejected.push({...base,reason:'invalid-placement'});continue;}
      if(source.placements===undefined)continue;
      const placements=parsePageRegionPlacements(source.placements);
      if(!placements){rejected.push({...base,reason:'invalid-placement'});continue;}
      for(const placement of placements){
        const row={...base,pageKey:placement.pageKey,regionId:placement.regionId};
        if(!pageKeys.has(placement.pageKey)){rejected.push({...row,reason:'unknown-page'});continue;}
        const region=regionMap.get(placementIdentity(placement.pageKey,placement.regionId));
        if(!region){rejected.push({...row,reason:'unknown-region'});continue;}
        if(!region.allowedCapabilities.includes(capability)){rejected.push({...row,reason:'capability-not-allowed'});continue;}
        const order=placement.order??source.order;
        candidates.push({...row,capability,order,identity:tupleIdentity(placement.pageKey,placement.regionId,pluginId,localId)});
      }
    }
  };
  collect(sidePanels,SIDE);collect(bottomPanels,BOTTOM);
  const counts=new Map<string,number>();
  for(const candidate of candidates)counts.set(candidate.identity,(counts.get(candidate.identity)??0)+1);
  const unique=candidates.filter(candidate=>{
    if(counts.get(candidate.identity)===1)return true;
    rejected.push({pluginId:candidate.pluginId,contributionLocalId:candidate.contributionLocalId,pageKey:candidate.pageKey,regionId:candidate.regionId,reason:'duplicate-placement'});return false;
  }).sort((a,b)=>a.order-b.order||compare(a.pluginId,b.pluginId)||compare(a.contributionLocalId,b.contributionLocalId)||compare(a.pageKey,b.pageKey)||compare(a.regionId,b.regionId));
  const accepted:PageRegionProjectedPlacement[]=[],used=new Map<string,number>();
  for(const candidate of unique){
    const region=regionMap.get(placementIdentity(candidate.pageKey,candidate.regionId))!;
    const key=placementIdentity(candidate.pageKey,candidate.regionId),count=used.get(key)??0;
    if(count>=region.capacity){rejected.push({pluginId:candidate.pluginId,contributionLocalId:candidate.contributionLocalId,pageKey:candidate.pageKey,regionId:candidate.regionId,reason:'capacity-exceeded'});continue;}
    used.set(key,count+1);
    accepted.push(Object.freeze({
      pageKey:candidate.pageKey,regionId:candidate.regionId,pluginId:candidate.pluginId,
      contributionLocalId:candidate.contributionLocalId,capability:candidate.capability,order:candidate.order,
      key:tupleIdentity(candidate.pageKey,candidate.regionId,candidate.pluginId,candidate.contributionLocalId),
    }));
  }
  rejected.sort((a,b)=>compare(a.pageKey,b.pageKey)||compare(a.regionId,b.regionId)||compare(a.pluginId,b.pluginId)||compare(a.contributionLocalId,b.contributionLocalId)||compare(a.reason,b.reason));
  return Object.freeze({placements:Object.freeze(accepted),rejected:Object.freeze(rejected.map(item=>Object.freeze(item)))});
}
