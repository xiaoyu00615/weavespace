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
export function DocumentToolsHost({blocked}:{blocked:boolean}){
 const {state}=useWorkspace(),{ready,registry}=useCapabilities();
 const knownText=(tab:DocTab)=>{
  const viewer=registry.resolveViewer(tab.extension);
  if(!viewer.ok)return false;
  const provider=registry.runtime.status(viewer.providerId);
  return provider?.status==='ACTIVE'&&provider.fileExtensions.includes(tab.extension);
 };
 const target=focusedDocumentTools(state,blocked||!ready,knownText);
 const execution=useDocumentToolExecution(blocked,target?.identity??null,knownText);
 if(!target)return null;
 const contributions=collectDocumentTools(registry.runtime,target.context);
 const model=projectDocumentTools(contributions,target.context);
 if(!model.menus.length&&!model.top.length)return null;
 return <DocumentToolSurface key={target.identity} model={model} {...execution}/>;
}
