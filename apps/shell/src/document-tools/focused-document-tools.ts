/** Project toolbar context is derived from the visible focused view, never
 * from a plugin-provided path, selection or authorization bit. */
import type {DocumentToolsContext} from '../../../../packages/contracts/document-tools.ts';
import {isBinaryPreviewExtension} from '../../../../packages/contracts/readonly-preview.ts';
import type {WorkspaceState,DocTab} from '../state/types.ts';
import {visibleGroupIds} from '../state/workspace-view-groups.ts';
import {captureEditSource,admitsEditSource} from '../state/edit-source.ts';
import {hasSelectedPaneResource} from '../resource-views/workspace-resource-state.ts';

export function focusedDocumentTools(state:WorkspaceState,blocked:boolean,knownText:(tab:DocTab)=>boolean){
 if(blocked||hasSelectedPaneResource(state)||state.navKey!=='projects'||!visibleGroupIds(state.layoutTree).includes(state.focusedGroupId))return null;
 const group=state.viewGroups[state.focusedGroupId],instance=group?.activeViewInstanceId?state.viewInstances[group.activeViewInstanceId]:null;
 const tab=instance?state.tabs.find(t=>t.docId===instance.docId):null;
 if(!group||!instance||instance.groupId!==state.focusedGroupId||!tab||tab.mode!==state.mode)return null;
 const binary=isBinaryPreviewExtension(tab.extension);
 // Unknown format is not inferred to be text just because a viewer fallback exists.
 if(!binary&&!knownText(tab))return null;
 const source=captureEditSource(state,tab.docId,instance.viewInstanceId);
 const context:DocumentToolsContext={extension:tab.extension,kind:binary?'binary':'text',mode:group.mode,
  writable:!binary&&group.mode==='editor'&&!tab.saving&&!!source&&admitsEditSource(state,tab.docId,source,'edit')&&(tab.mode!=='live'||!!tab.sessionId&&!!instance.hostViewId)};
 return {context,docId:tab.docId,viewInstanceId:instance.viewInstanceId,identity:JSON.stringify([state.workspaceMode,state.workspaceKey,state.mode,state.docLifecycle[tab.docId],instance.viewInstanceId,instance.hostViewId,group.mode,tab.extension])};
}
