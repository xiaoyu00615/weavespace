import {
 WORKBENCH_PAGE_KEY,WORKBENCH_SIDE_REGION,WORKBENCH_BOTTOM_REGION,
} from '../../../../packages/contracts/project-workbench-regions.ts';
import {findActiveCorePage,type PrimaryPageContribution} from './primary-pages.ts';
import {projectPageRegionPlacements,type PageRegionContribution,type PageRegionProjection} from './page-regions.ts';
import type {SidePanelContribution} from './side-panels.ts';
import type {BottomPanelContribution} from './bottom-panels.ts';
import type {PageRegionAllowedCapability} from '../../../../packages/contracts/page-regions.ts';

type Source=SidePanelContribution|BottomPanelContribution;
export type WorkbenchPlacedPanel<T>=T&{readonly instanceKey:string};
export interface WorkbenchRegionBinding<T>{
 readonly region:PageRegionContribution|null;
 readonly panels:readonly WorkbenchPlacedPanel<T>[];
}
export interface WorkbenchRegionSnapshot{
 readonly side:WorkbenchRegionBinding<SidePanelContribution>;
 readonly bottom:WorkbenchRegionBinding<BottomPanelContribution>;
 readonly projection:PageRegionProjection;
}
const sourceIdentity=(p:Pick<Source,'owner'|'id'>)=>JSON.stringify([p.owner,p.id]);

/** Host compatibility adapts missing placement only; never mutate plugin descriptors. */
function prepare<T extends Source>(sources:readonly T[],target:PageRegionContribution|null){
 const counts=new Map<string,number>();
 for(const p of sources){const key=sourceIdentity(p);counts.set(key,(counts.get(key)??0)+1);}
 const unique=new Map<string,T>();
 const candidates=sources.map(p=>{
  const key=sourceIdentity(p);
  // An ambiguous original renderer cannot become an accepted placement.
  if(counts.get(key)!==1)return {...p,placementError:true};
  unique.set(key,p);
  if(!target||p.placementError||p.placements!==undefined)return p;
  return {...p,placements:[{pageKey:target.pageKey,regionId:target.id}]};
 });
 return {candidates,unique};
}
function binding<T extends Source>(target:PageRegionContribution|null,capability:PageRegionAllowedCapability,projection:PageRegionProjection,sources:ReadonlyMap<string,T>):WorkbenchRegionBinding<T>{
 const panels:WorkbenchPlacedPanel<T>[]=[];
 if(target)for(const placement of projection.placements){
  if(placement.pageKey!==target.pageKey||placement.regionId!==target.id||placement.capability!==capability)continue;
  const source=sources.get(JSON.stringify([placement.pluginId,placement.contributionLocalId]));
  if(!source||source.key!==placement.pluginId+':'+placement.contributionLocalId||source.placementError)continue;
  const placed:WorkbenchPlacedPanel<T>=Object.assign({},source,{order:placement.order,instanceKey:placement.key});
  Object.freeze(placed);
  panels.push(placed);
 }
 return Object.freeze({region:target,panels:Object.freeze(panels)});
}

/** Single allocation for explicit and compatible placements, and a join to the original render ports.
 * Region declarations and source rows are the validated, active Registry projections.
 * Legacy collectors and persisted owner:id selection keys remain unchanged.
 */
export function projectWorkbenchRegionPanels(
 pages:readonly PrimaryPageContribution[],
 regions:readonly PageRegionContribution[],
 sidePanels:readonly SidePanelContribution[],
 bottomPanels:readonly BottomPanelContribution[],
):WorkbenchRegionSnapshot{
 const workbench=findActiveCorePage(pages,'projects');
 const declared=regions.filter(r=>r.pageKey===WORKBENCH_PAGE_KEY);
 const exact=(role:'side-dock'|'bottom-dock',id:string):PageRegionContribution|null=>{
  if(!workbench||workbench.key!==WORKBENCH_PAGE_KEY)return null;
  const matches=declared.filter(r=>r.id===id||r.role===role);
  if(matches.length!==1)return null;
  const candidate=matches[0];
  return candidate.owner===workbench.owner&&candidate.pageId===workbench.id&&candidate.id===id&&candidate.role===role?candidate:null;
 };
 const side=exact('side-dock',WORKBENCH_SIDE_REGION),bottom=exact('bottom-dock',WORKBENCH_BOTTOM_REGION);
 // No untrusted reserved canonical region or duplicate declaration enters the allocation.
 const targets=[...regions.filter(r=>r.pageKey!==WORKBENCH_PAGE_KEY),...(side?[side]:[]),...(bottom?[bottom]:[])];
 const s=prepare(sidePanels,side),b=prepare(bottomPanels,bottom);
 const projection=projectPageRegionPlacements(targets,s.candidates,b.candidates);
 return Object.freeze({
  side:binding(side,'workspace.side-panel',projection,s.unique),
  bottom:binding(bottom,'workspace.bottom-panel',projection,b.unique),
  projection,
 });
}

export const EMPTY_WORKBENCH_REGION_PANELS=projectWorkbenchRegionPanels([],[],[],[]);
