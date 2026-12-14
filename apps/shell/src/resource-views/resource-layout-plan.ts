import {projectResourceReference,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import {findEntryByPath} from '../components/tree-model.ts';
import {instantiateLayoutPreset} from '../state/layout-presets.ts';
import {listPanes} from '../state/layout-tree.ts';
import {workspaceReducer} from '../state/workspace-reducer.ts';
import type {WorkspaceAction,WorkspaceState} from '../state/types.ts';
import {openPaneResource,resourcePaneScope,type ResourceAdmission} from './pane-resource-state.ts';
import {paneResourcesOf} from './workspace-resource-state.ts';
import {decodeResourceLayout,type ResourceLayoutRecord} from './resource-layout-record.ts';
import type {ComparisonItem} from './compare-plan.ts';

export function resolveSavedResource(state:WorkspaceState,path:string,owner:(ext:string)=>string|null,admit:ResourceAdmission):ResourceReference|null{
 if(!resourcePaneScope(state)||!state.workspaceKey||!state.activeProjectId)return null;
 const levels=state.treeByProject[state.activeProjectId],parent=path.split('/').slice(0,-1).join('/');
 if(!levels||levels[parent]?.status!=='ready')return null;
 const node=findEntryByPath(levels,path);
 if(node?.kind!=='file'||node.path!==path||!node.anchor||!node.extension)return null;
 const providerId=owner(node.extension);if(!providerId)return null;
 const ref=projectResourceReference({workspaceKey:state.workspaceKey,projectId:state.activeProjectId,path,anchor:node.anchor,extension:node.extension,providerId});
 return ref&&admit(ref)?ref:null;
}
export function planResourceLayoutRestore(state:WorkspaceState,input:ResourceLayoutRecord,owner:(ext:string)=>string|null,admit:ResourceAdmission):
 {action:Extract<WorkspaceAction,{type:'RESOURCE_LAYOUT_RESTORE'}>;items:readonly ComparisonItem[]}|null{
 if(!resourcePaneScope(state)||paneResourcesOf(state).views.length)return null;
 const record=decodeResourceLayout(JSON.stringify(input),state.workspaceKey!,state.activeProjectId!);if(!record)return null;
 const layout=instantiateLayoutPreset(record.shape,state);
 if(!layout.ok||listPanes(state.layoutTree).some(p=>!layout.groupIds.includes(p.groupId)))return null;
 const target=workspaceReducer(state,{type:'APPLY_LAYOUT_PRESET',layoutTree:layout.tree});
 let resources=paneResourcesOf(target);
 const items:ComparisonItem[]=[],selected:{groupId:string;viewInstanceId:string}[]=[];
 for(const item of record.views){
  const reference=resolveSavedResource(state,item.path,owner,admit);if(!reference)return null;
  const groupId=layout.groupIds[item.slot],plan=openPaneResource(resources,target,groupId,reference,admit);
  if(!plan.ok)return null;
  resources=plan.state;items.push({id:plan.viewInstanceId,reference});
  if(item.selected)selected.push({groupId,viewInstanceId:plan.viewInstanceId});
 }
 return {action:{type:'RESOURCE_LAYOUT_RESTORE',layoutTree:layout.tree,resources:{...resources,selected},focusGroupId:layout.groupIds[record.focus]},items};
}
