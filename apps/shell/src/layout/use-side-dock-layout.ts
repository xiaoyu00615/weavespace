import { useSyncExternalStore } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
export function useSideDockLayout(){
  const {sideDock}=useDocumentActions();
  const snapshot=useSyncExternalStore(sideDock.subscribe,sideDock.snapshot);
  return {snapshot,select:(key:string|null,explicit:boolean)=>sideDock.select(key,explicit,snapshot),
    resize:(width:number)=>sideDock.resize(width,snapshot)};
}
