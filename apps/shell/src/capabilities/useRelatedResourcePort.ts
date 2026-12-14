import {useLayoutEffect,useMemo,useState} from 'react';
import type {RelatedResourceViewPort} from '../../../../packages/contracts/related-resource.ts';
import {useWorkspace} from '../state/WorkspaceContext';
import {useCapabilities} from './CapabilityContext';
import {createRelatedResourceReader,projectRelatedResourceReader} from '../state/related-resource-reader.ts';
import {fetchProjectPreview} from '../state/project-preview.ts';
import type {ViewerResolution} from './registry.ts';

/** Explicit audited owners only; capability declarations alone do not grant reads. */
const RELATED_OWNERS=new Set(['weavespace.markdown']);
export function useRelatedResourcePort(docId:string,viewInstanceId:string,viewer:ViewerResolution):RelatedResourceViewPort|undefined{
 const {state,getState,subscribe}=useWorkspace();
 const {registry,revision,ready}=useCapabilities();
 const tab=state.tabs.find(t=>t.docId===docId),instance=state.viewInstances[viewInstanceId];
 const providerId=viewer.ok&&viewer.viewer.acceptsRelatedResources===true&&RELATED_OWNERS.has(viewer.providerId)?viewer.providerId:null;
 const group=instance?.groupId?state.viewGroups[instance.groupId]:null;
 const admitted=ready&&state.mode==='live'&&state.workspaceMode==='multi'&&state.navKey==='projects'&&!!tab?.sessionId&&!!instance?.hostViewId&&state.activeProjectId===tab?.projectId&&group?.mode==='preview'&&group.activeViewInstanceId===viewInstanceId&&!!providerId;
 const scope=useMemo(()=>({docId,viewInstanceId,providerId,admitted}),[docId,viewInstanceId,providerId,admitted,state.workspaceKey,state.activeProjectId,state.docLifecycle[docId],tab?.sessionId,tab?.path,tab?.extension,tab?.revision,tab?.buffer,instance?.hostViewId,instance?.groupId,revision]);
 const [mounted,setMounted]=useState<{scope:typeof scope;port:RelatedResourceViewPort}|null>(null);
 useLayoutEffect(()=>{
  if(!scope.admitted||!scope.providerId){setMounted(null);return;}
  const reader=createRelatedResourceReader({
   getState,
   subscribe(listener){const a=subscribe(()=>listener()),b=registry.runtime.subscribeLifecycle(()=>listener());return()=>{a();b();};},
   providerFor(extension){const v=registry.resolveViewer(extension);return v.ok&&v.viewer.acceptsRelatedResources===true&&RELATED_OWNERS.has(v.providerId)?v.providerId:null;},
   binaryAllowed(extension){const v=registry.resolveViewer(extension);return v.ok&&v.providerId==='weavespace.image-viewer'&&v.viewer.acceptsBytes===true;},
   read:fetchProjectPreview,
  },{docId:scope.docId,viewInstanceId:scope.viewInstanceId,providerId:scope.providerId});
  setMounted({scope,port:projectRelatedResourceReader(reader)});
  return()=>reader.dispose();
 },[scope,registry,getState,subscribe]);
 return mounted?.scope===scope?mounted.port:undefined;
}
