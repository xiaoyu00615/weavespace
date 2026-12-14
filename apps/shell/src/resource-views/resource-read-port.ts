import {admitsProjectResource,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import type {WorkspaceState} from '../state/types.ts';
import type {ShellCapabilityRegistry} from '../capabilities/registry.ts';
import {fetchProjectPreview} from '../state/project-preview.ts';
import {hasCurrentResourceAnchor} from './workspace-resource-state.ts';
import type {ResourceReadPort} from './resource-controller.ts';

export function createResourceReadPort(getState:()=>WorkspaceState,registry:Pick<ShellCapabilityRegistry,'resolveViewer'|'runtime'>):ResourceReadPort{
 function admitted(ref:ResourceReference){
  const s=getState(),v=registry.resolveViewer(ref.extension);
  const owner=v.ok?registry.runtime.status(v.providerId):null;
  return hasCurrentResourceAnchor(s,ref)&&admitsProjectResource(ref,{
   mode:s.mode,workspaceMode:s.workspaceMode,navKey:s.navKey,workspaceKey:s.workspaceKey,activeProjectId:s.activeProjectId,
   projectReady:s.projects.some(p=>p.projectId===ref.projectId&&p.status==='READY'),
   viewer:v.ok?{providerId:v.providerId,active:owner?.status==='ACTIVE'&&owner.fileExtensions.includes(ref.extension),
    acceptsBytes:v.viewer.acceptsBytes===true&&typeof v.viewer.inspectBytes==='function',extensions:v.viewer.extensions}:null,
  });
 }
 return {
  admitted,read:(ref,signal,allowed,maxBytes)=>fetchProjectPreview(ref,signal,allowed,maxBytes),
  inspect(ref,bytes){
   if(!admitted(ref))return null;
   const v=registry.resolveViewer(ref.extension);
   return v.ok&&v.providerId===ref.providerId?v.viewer.inspectBytes?.(ref.path,bytes)??null:null;
  },
 };
}
