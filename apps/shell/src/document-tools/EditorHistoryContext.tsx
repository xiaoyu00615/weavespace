import {createContext,useContext,useLayoutEffect,useRef,type ReactNode} from 'react';
import {useWorkspace} from '../state/WorkspaceContext';
import {useDocumentActions} from '../state/DocumentActionsContext';
import {createEditorHistoryController} from './editor-history-controller.ts';

type Controller=ReturnType<typeof createEditorHistoryController>;
type Access=()=>Controller|null;
const HistoryContext=createContext<Access>(()=>null);

/** One controller per mounted workspace, not per pane. Subscribe only after
 * commit; StrictMode cleanup disposes the old instance before replay.
 */
export function EditorHistoryProvider({children}:{children:ReactNode}){
 const {getState,subscribe}=useWorkspace();
 const actions=useDocumentActions(),actionsRef=useRef(actions);
 const controller=useRef<Controller|null>(null);
 const access=useRef<Access>(()=>controller.current);
 useLayoutEffect(()=>{actionsRef.current=actions;},[actions]);
 useLayoutEffect(()=>{
  const h=createEditorHistoryController({
   getState,subscribe,
   // This recorder is reached only by the existing project source editor.
   // Actual authorization remains at admitsEditSource and editDoc.
   // Format tool eligibility is a separate, future trusted policy.
   writable:(_state,tab)=>!tab.saving,
   editDoc:(id,text,source)=>actionsRef.current.editDoc(id,text,source)
  });
  controller.current=h;
  return ()=>{controller.current=null;h.dispose();};
 },[getState,subscribe]);
 return <HistoryContext.Provider value={access.current}>{children}</HistoryContext.Provider>;
}
export function useEditorHistoryAccess(){return useContext(HistoryContext);}
