import {resourceRequestKey,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import type {ResourcePaneCommitAction,WorkspaceState,WorkspaceAction} from '../state/types.ts';
import {workspaceReducer} from '../state/workspace-reducer.ts';
import {planResourcePlacement} from './resource-placement.ts';
import type {ResourceAdmission} from './pane-resource-state.ts';
export interface ComparisonItem{readonly id:string;readonly reference:ResourceReference}
export interface ComparisonPlan{readonly action:Extract<WorkspaceAction,{type:'RESOURCE_COMPARE_COMMIT'}>;readonly items:readonly ComparisonItem[]}
/** New bounded comparison region alongside the active pane; preserve all original groups. */
export function planResourceComparison(state:WorkspaceState,refs:readonly ResourceReference[],admit:ResourceAdmission):ComparisonPlan|null{
 if(refs.length<2||refs.length>4||new Set(refs.map(resourceRequestKey)).size!==refs.length||new Set(refs.map(r=>r.path)).size!==refs.length)return null;
 let next=state;
 const groups:string[]=[],steps:ResourcePaneCommitAction[]=[],items:ComparisonItem[]=[];
 for(let i=0;i<refs.length;i++){
  const target=i===0?state.focusedGroupId:i===1?groups[0]:i===2?groups[refs.length===3?1:0]:groups[1];
  const plan=planResourcePlacement(next,target,refs[i],i<2?'right':'below',admit);
  if(!plan.ok||!plan.action.split)return null;
  const applied=workspaceReducer(next,plan.action);if(applied===next)return null;
  groups.push(plan.action.split.newGroupId);steps.push(plan.action);items.push({id:plan.viewInstanceId,reference:refs[i]});next=applied;
 }
 return {action:{type:'RESOURCE_COMPARE_COMMIT',steps},items};
}
