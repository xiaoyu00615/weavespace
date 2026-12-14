import type {ResourceReference,ResourceOpenPlacement} from '../../../../packages/contracts/resource-view.ts';
import type {WorkspaceAction,WorkspaceState} from '../state/types.ts';
import {planSplitLayout} from '../state/layout-operations.ts';
import {workspaceReducer} from '../state/workspace-reducer.ts';
import {openPaneResource,type ResourceAdmission} from './pane-resource-state.ts';
import {paneResourcesOf} from './workspace-resource-state.ts';

type Commit=Extract<WorkspaceAction,{type:'RESOURCE_PANE_COMMIT'}>;
/** Dry-run the existing reducer; no Host view and no intermediate split commit. */
export function planResourcePlacement(state:WorkspaceState,groupId:string,ref:ResourceReference,placement:Exclude<ResourceOpenPlacement,'single'>,admit:ResourceAdmission):
 {ok:true;action:Commit;viewInstanceId:string}|{ok:false}{
 let target=state,split:Commit['split'];
 if(placement!=='current-pane'){
  if(placement!=='right'&&placement!=='below')return {ok:false};
  const planned=planSplitLayout(state,{groupId,orientation:placement==='right'?'horizontal':'vertical'});
  if(!planned.ok)return {ok:false};
  split=planned.action;
  target=workspaceReducer(state,{...planned.action,empty:true});
  if(!target.viewGroups[split.newGroupId]||target===state)return {ok:false};
  groupId=split.newGroupId;
 }
 const plan=openPaneResource(paneResourcesOf(target),target,groupId,ref,admit);
 if(!plan.ok)return {ok:false};
 return {ok:true,viewInstanceId:plan.viewInstanceId,action:{type:'RESOURCE_PANE_COMMIT',resources:plan.state,focusGroupId:plan.focusGroupId,...(split?{split}:{})}};
}
