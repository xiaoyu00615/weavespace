import {createContext,useContext,useEffect,useMemo,useState,useSyncExternalStore,type ReactNode} from 'react';
import {useWorkspace} from './WorkspaceContext.tsx';
import {useCapabilities} from '../capabilities/CapabilityContext.tsx';
import {createProjectPreviewController,fetchProjectPreview,type ProjectPreviewState,type ProjectPreviewTarget} from './project-preview.ts';
interface ContextValue {state:ProjectPreviewState;open(target:ProjectPreviewTarget):Promise<void>;close():void}
const Context=createContext<ContextValue|null>(null);
export function ProjectPreviewProvider({children}:{children:ReactNode}){
  const {getState,subscribe}=useWorkspace();
  const {registry}=useCapabilities();
  const [controller]=useState(()=>createProjectPreviewController(fetchProjectPreview,target=>{
    const state=getState();
    const viewer=registry.resolveViewer(target.extension);
    return state.navKey==='projects'&&state.mode==='live'&&state.workspaceMode==='multi'&&state.workspaceKey===target.workspaceKey&&
      state.activeProjectId===target.projectId&&state.projects.some(p=>p.projectId===target.projectId&&p.status==='READY')&&
      viewer.ok&&viewer.providerId==='weavespace.image-viewer'&&viewer.viewer.acceptsBytes===true;
  }));
  const state=useSyncExternalStore(controller.subscribe,controller.getState,controller.getState);
  useEffect(()=>{
    const unsubscribe=subscribe((previous,current)=>{
      if(previous.activeProjectId!==current.activeProjectId||previous.workspaceKey!==current.workspaceKey||
         previous.mode!==current.mode||previous.workspaceMode!==current.workspaceMode||previous.navKey!==current.navKey)controller.close();
      else controller.invalidate();
    });
    const stop=registry.runtime.subscribeLifecycle(()=>controller.invalidate());
    return()=>{unsubscribe();stop();controller.close();};
  },[controller,registry,subscribe]);
  const value=useMemo(()=>({state,open:controller.open,close:controller.close}),[state,controller]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useProjectPreview(){
  const value=useContext(Context);
  if(!value)throw Error('ProjectPreviewProvider missing');
  return value;
}
