import {projectResourceReference,resourceRequestKey,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import {isBinaryPreviewExtension} from '../../../../packages/contracts/readonly-preview.ts';
import type {WorkspaceState} from '../state/types.ts';
import type {ResourceAdmission} from './pane-resource-state.ts';
import {resourcePaneScope} from './pane-resource-state.ts';
/** Only already loaded, ready tree layers; no recursive disk scan or new permission. */
export function comparisonCandidates(s:WorkspaceState,owner:(extension:string)=>string|null,admit:ResourceAdmission):ResourceReference[]{
 if(!resourcePaneScope(s)||!s.workspaceKey||!s.activeProjectId)return [];
 const results=new Map<string,ResourceReference>();
 for(const level of Object.values(s.treeByProject[s.activeProjectId]??{})){
  if(level.status!=='ready')continue;
  for(const node of level.entries){
   if(node.kind!=='file'||!node.path||!node.anchor||!node.extension||!isBinaryPreviewExtension(node.extension))continue;
   const providerId=owner(node.extension);if(!providerId)continue;
   const ref=projectResourceReference({workspaceKey:s.workspaceKey,projectId:s.activeProjectId,path:node.path,anchor:node.anchor,extension:node.extension,providerId});
   if(ref&&admit(ref))results.set(resourceRequestKey(ref),ref);
  }
 }
 return [...results.values()];
}
