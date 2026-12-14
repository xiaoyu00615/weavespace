import {findPaneByGroup,layoutPaneCount,type LayoutNode} from './layout-tree.ts';
import type {WorkspaceAction,WorkspaceState} from './types.ts';

/** Runtime presentation only. The layout tree and every mounted view remain authoritative. */
export function nodeContainsGroup(node:LayoutNode,groupId:string):boolean{
 return node.type==='pane'?node.groupId===groupId:node.children.some(child=>nodeContainsGroup(child,groupId));
}
export function paneIsPresented(state:WorkspaceState,groupId:string):boolean{
 return !state.maximizedGroupId||state.maximizedGroupId===groupId;
}
export function withPanePresentation(previous:WorkspaceState,next:WorkspaceState,action:WorkspaceAction):WorkspaceState{
 let target=previous.maximizedGroupId??null;
 if(action.type==='TOGGLE_PANE_MAXIMIZED'){
  target=target===action.groupId?null:action.groupId;
 }else if(previous.layoutTree!==next.layoutTree||previous.workspaceKey!==next.workspaceKey||
  previous.mode!==next.mode||previous.workspaceMode!==next.workspaceMode||previous.activeProjectId!==next.activeProjectId||
  previous.navKey!==next.navKey||next.focusedGroupId!==target){
  target=null;
 }
 if(target&&(next.navKey!=='projects'||next.focusedGroupId!==target||layoutPaneCount(next.layoutTree)<2||!findPaneByGroup(next.layoutTree,target)))target=null;
 return (next.maximizedGroupId??null)===target?next:{...next,maximizedGroupId:target};
}
