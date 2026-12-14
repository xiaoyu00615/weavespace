import type {WorkspaceAction,WorkspaceState} from '../state/types.ts';
import {findEntryByPath} from '../components/tree-model.ts';
import type {ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import {emptyPaneResources,reconcilePaneResources,resourcePaneScope,type PaneResourceState} from './pane-resource-state.ts';

const EMPTY=emptyPaneResources();
export const paneResourcesOf=(s:WorkspaceState):PaneResourceState=>s.paneResources??EMPTY;
export function hasSelectedPaneResource(s:WorkspaceState,groupId=s.focusedGroupId):boolean{
 return paneResourcesOf(s).selected.some(a=>a.groupId===groupId);
}
/** A cached loaded tree entry is a precondition, never filesystem authority. */
export function hasCurrentResourceAnchor(s:WorkspaceState,r:ResourceReference):boolean{
 const levels=s.treeByProject[r.projectId];if(!levels)return false;
 const entry=findEntryByPath(levels,r.path);
 return entry?.kind==='file'&&entry.path===r.path&&entry.anchor===r.anchor&&entry.extension===r.extension;
}
export function withPaneResources(previous:WorkspaceState,next:WorkspaceState,action:WorkspaceAction):WorkspaceState{
 if(!previous.paneResources&&action.type!=='RESOURCE_PANE_COMMIT')return next;
 let resources=action.type==='RESOURCE_PANE_COMMIT'?action.resources:paneResourcesOf(previous);
 // Keep the serial across scope invalidation; never revive a previously closed ID.
 if(action.type==='RESOURCE_PANE_TEXT'){
  const selected=resources.selected.filter(x=>x.groupId!==action.groupId);
  if(selected.length!==resources.selected.length)resources={...resources,selected};
 }
 if(resources.views.length||resources.selected.length||resources.scope!==null)resources=reconcilePaneResources(resources,next,r=>hasCurrentResourceAnchor(next,r));
 return next.paneResources===resources?next:{...next,paneResources:resources};
}
