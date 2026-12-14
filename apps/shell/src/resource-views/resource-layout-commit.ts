import type {WorkspaceAction,WorkspaceState} from '../state/types.ts';
import {listPanes,parseLayoutTree} from '../state/layout-tree.ts';
import {paneResourcesOf,hasCurrentResourceAnchor} from './workspace-resource-state.ts';
import {resourcePaneScope} from './pane-resource-state.ts';
/** Compose existing reducers without publishing a partial layout or replacing text groups. */
export function applyResourceLayoutRestore(state:WorkspaceState,action:Extract<WorkspaceAction,{type:'RESOURCE_LAYOUT_RESTORE'}>,reduce:(s:WorkspaceState,a:WorkspaceAction)=>WorkspaceState):WorkspaceState{
 const parsed=parseLayoutTree(action.layoutTree),scope=resourcePaneScope(state),views=action.resources.views;
 if(!parsed.ok||!scope||action.resources.scope!==scope||paneResourcesOf(state).views.length||views.length<1||views.length>16)return state;
 const groups=listPanes(parsed.value).map(p=>p.groupId);
 if(!groups.includes(action.focusGroupId)||listPanes(state.layoutTree).some(p=>!groups.includes(p.groupId)))return state;
 if(views.some(v=>!groups.includes(v.groupId)||v.reference.workspaceKey!==state.workspaceKey||v.reference.projectId!==state.activeProjectId||!hasCurrentResourceAnchor(state,v.reference)))return state;
 if(new Set(views.map(v=>v.viewInstanceId)).size!==views.length)return state;
 const target=reduce(state,{type:'APPLY_LAYOUT_PRESET',layoutTree:parsed.value});
 const result=reduce(target,{type:'RESOURCE_PANE_COMMIT',resources:action.resources,focusGroupId:action.focusGroupId});
 return paneResourcesOf(result).views.length===views.length&&result.focusedGroupId===action.focusGroupId?result:state;
}
