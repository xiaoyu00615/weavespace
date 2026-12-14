import type {ResourcePaneCommitAction,WorkspaceAction,WorkspaceState} from '../state/types.ts';
import {paneResourcesOf} from './workspace-resource-state.ts';
/** Pure fold; observers see exactly one commit or the original state. */
export function applyResourceComparison(state:WorkspaceState,steps:readonly ResourcePaneCommitAction[],reduce:(s:WorkspaceState,a:WorkspaceAction)=>WorkspaceState):WorkspaceState{
 if(steps.length<2||steps.length>4)return state;
 let next=state;
 const ids=new Set<string>();
 for(const step of steps){
  if(step.type!=='RESOURCE_PANE_COMMIT'||!step.split||next.viewGroups[step.split.newGroupId])return state;
  const updated=reduce(next,step);
  if(updated===next)return state;
  const selected=paneResourcesOf(updated).selected.find(x=>x.groupId===step.split?.newGroupId);
  if(!selected||ids.has(selected.viewInstanceId)||!paneResourcesOf(updated).views.some(v=>v.viewInstanceId===selected.viewInstanceId&&v.groupId===selected.groupId))return state;
  ids.add(selected.viewInstanceId);next=updated;
 }
 return [...ids].every(id=>paneResourcesOf(next).views.some(v=>v.viewInstanceId===id))?next:state;
}
