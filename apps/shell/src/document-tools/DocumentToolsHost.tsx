import type {ReactNode} from 'react';
import {DocumentToolContext,useDocumentToolContext} from './DocumentToolContext';
import {useCapabilities} from '../capabilities/CapabilityContext';
import {useWorkspace} from '../state/WorkspaceContext';
import {collectDocumentTools} from '../../../../packages/document-tools/registry.ts';
import {projectDocumentTools} from '../../../../packages/document-tools/presentation.ts';
import {focusedDocumentTools} from './focused-document-tools.ts';
import {DocumentToolSurface} from './DocumentToolSurface';
import {useDocumentToolExecution} from './useDocumentToolExecution';
import type {DocTab} from '../state/types.ts';

/** Shared strip, not a pane-local duplicate. Fresh registry reads follow
 * capability lifecycle; no fallback owner guessed from a file extension. */
export function DocumentToolsProvider({blocked,children}:{blocked:boolean;children:ReactNode}){
 const {state}=useWorkspace(),{ready,registry}=useCapabilities();
 const knownText=(tab:DocTab)=>{
  const viewer=registry.resolveViewer(tab.extension);
  if(!viewer.ok)return false;
  const provider=registry.runtime.status(viewer.providerId);
  return provider?.status==='ACTIVE'&&provider.fileExtensions.includes(tab.extension);
 };
 const target=focusedDocumentTools(state,blocked||!ready,knownText);
 const execution=useDocumentToolExecution(blocked,target?.identity??null,knownText);
 const model=target?projectDocumentTools(collectDocumentTools(registry.runtime,target.context),target.context):null;
 return <DocumentToolContext.Provider value={target&&model?{identity:target.identity,model,execution}:null}>{children}</DocumentToolContext.Provider>;
}
export function DocumentToolsHost(){
 const tools=useDocumentToolContext();
 if(!tools||!tools.model.menus.length&&!tools.model.top.length&&!tools.model.help?.length)return null;
 return <DocumentToolSurface key={tools.identity} model={tools.model} canInvoke={tools.execution.canInvoke} invoke={tools.execution.invoke} beginHelp={tools.execution.beginHelp} compositionBlocked={tools.execution.compositionBlocked}/>;
}
