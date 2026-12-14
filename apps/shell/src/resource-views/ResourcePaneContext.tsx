import {createContext,useContext,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import {useWorkspace} from '../state/WorkspaceContext';
import {useCapabilities} from '../capabilities/CapabilityContext';
import type {ProjectPreviewTarget} from '../state/project-preview.ts';
import {projectResourceReference,type ResourceOpenPlacement,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import {planResourcePlacement} from './resource-placement.ts';
import {planResourceComparison} from './compare-plan.ts';
import {stageResourceComparison,stageResourceSet,type ComparisonResult} from './compare-stage.ts';
import {planResourceLayoutRestore} from './resource-layout-plan.ts';
import type {ResourceLayoutRecord} from './resource-layout-record.ts';
import {createResourceReadPort} from './resource-read-port.ts';
import {createResourceController} from './resource-controller.ts';
import {activatePaneResource,closePaneResource,reconcilePaneResources,resourcePaneScope} from './pane-resource-state.ts';
import {hasSelectedPaneResource,paneResourcesOf} from './workspace-resource-state.ts';
import {activePaneSubject,mixedPaneTabs} from './pane-subject.ts';

type Controller=ReturnType<typeof createResourceController>;
interface ContextValue{
 controller:Controller;
 presentationScope:object;
 admitted:ReturnType<typeof createResourceReadPort>['admitted'];
 open(target:ProjectPreviewTarget,groupId:string,placement?:Exclude<ResourceOpenPlacement,'single'>):boolean;
 compare(refs:readonly ResourceReference[],signal:AbortSignal):Promise<ComparisonResult>;
 restoreLayout(record:ResourceLayoutRecord,allowed:()=>boolean,signal:AbortSignal):Promise<ComparisonResult>;
 activate(id:string):void;
 close(id:string):void;
 selectText(groupId?:string):void;
}
const Context=createContext<ContextValue|null>(null);
export function ResourcePaneProvider({children}:{children:ReactNode}){
 const {state,getState,subscribe,dispatch}=useWorkspace();
 const {registry}=useCapabilities();
 const [port]=useState(()=>createResourceReadPort(getState,registry));
 const [controller]=useState(()=>createResourceController(port));
 const comparisonPending=useRef(false);
 const scopeKey=resourcePaneScope(state);
 const presentationScope=useMemo(()=>Object.freeze({}),[scopeKey]);
 useLayoutEffect(()=>{
  const stop=subscribe((previous,current)=>{
   const next=paneResourcesOf(current);
   for(const v of paneResourcesOf(previous).views)if(!next.views.some(n=>n.viewInstanceId===v.viewInstanceId))controller.close(v.viewInstanceId);
   if(controller.stats().views>0)controller.invalidate();
  });
  const lifecycle=registry.runtime.subscribeLifecycle(()=>{
   controller.invalidate();
   const current=getState(),before=paneResourcesOf(current);
   if(!before.views.length)return;
   const next=reconcilePaneResources(before,current,port.admitted);
   if(next!==before)dispatch({type:'RESOURCE_PANE_COMMIT',resources:next});
  });
  return()=>{stop();lifecycle();controller.clear();};
 },[controller,dispatch,getState,port,registry,subscribe]);
 const value:ContextValue={
  controller,presentationScope,admitted:port.admitted,
  open(target,groupId,placement='current-pane'){
   if(comparisonPending.current)return false;
   const viewer=registry.resolveViewer(target.extension);
   if(!viewer.ok)return false;
   const ref=projectResourceReference({...target,providerId:viewer.providerId});
   if(!ref)return false;
   const current=getState(),plan=planResourcePlacement(current,groupId,ref,placement,port.admitted);
   if(!plan.ok)return false;
   const result=controller.open(plan.viewInstanceId,ref);
   if(result!=='opened'&&result!=='already-open')return false;
   try{if(getState()!==current){if(result==='opened')controller.close(plan.viewInstanceId);return false;}dispatch(plan.action);}
   catch(err){if(result==='opened')controller.close(plan.viewInstanceId);throw err;}
   if(!paneResourcesOf(getState()).views.some(v=>v.viewInstanceId===plan.viewInstanceId)){controller.close(plan.viewInstanceId);return false;}
   return true;
  },
  async compare(refs,signal){
   if(comparisonPending.current||signal.aborted)return 'denied';
   const current=getState(),plan=planResourceComparison(current,refs,port.admitted);
   if(!plan)return 'denied';
   comparisonPending.current=true;
   try{return await stageResourceComparison(controller,plan.items,()=>getState()===current,signal,()=>{
    dispatch(plan.action);
    const next=paneResourcesOf(getState());
    return plan.items.every(item=>next.views.some(v=>v.viewInstanceId===item.id));
   });}finally{comparisonPending.current=false;}
  },
  async restoreLayout(record,allowed,signal){
   if(comparisonPending.current||signal.aborted||!allowed())return 'denied';
   const current=getState(),plan=planResourceLayoutRestore(current,record,ext=>{const v=registry.resolveViewer(ext);return v.ok?v.providerId:null;},port.admitted);
   if(!plan)return 'denied';
   comparisonPending.current=true;
   try{return await stageResourceSet(controller,plan.items,()=>getState()===current&&allowed(),signal,()=>{
    dispatch(plan.action);return plan.items.every(item=>paneResourcesOf(getState()).views.some(v=>v.viewInstanceId===item.id));
   });}finally{comparisonPending.current=false;}
  },
  activate(id){
   const current=getState(),plan=activatePaneResource(paneResourcesOf(current),current,id,port.admitted);
   if(plan.ok)dispatch({type:'RESOURCE_PANE_COMMIT',resources:plan.state,focusGroupId:plan.focusGroupId});
  },
  close(id){
   dispatch({type:'RESOURCE_PANE_COMMIT',resources:closePaneResource(paneResourcesOf(getState()),id)});
  },
  selectText(groupId){const current=getState(),target=groupId??current.focusedGroupId;if(hasSelectedPaneResource(current,target))dispatch({type:'RESOURCE_PANE_TEXT',groupId:target});},
 };
 return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useResourcePanes(){
 const value=useContext(Context);if(!value)throw Error('ResourcePaneProvider missing');return value;
}
export function useMixedPane(groupId:string){
 const {state}=useWorkspace(),resource=useResourcePanes();
 const resources=paneResourcesOf(state);
 return {subject:activePaneSubject(resources,state,groupId,resource.admitted),rows:mixedPaneTabs(resources,state,groupId,resource.admitted)};
}
export function useResourceRead(id:string){
 const {controller}=useResourcePanes();
 useSyncExternalStore(controller.subscribe,controller.getRevision,controller.getRevision);
 return controller.getView(id);
}
