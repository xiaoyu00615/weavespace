import {useCapabilities} from '../capabilities/CapabilityContext';
import {useWorkspace} from '../state/WorkspaceContext';
import {collectDocumentTools} from '../../../../packages/document-tools/registry.ts';
import {projectDocumentTools} from '../../../../packages/document-tools/presentation.ts';
import {focusedDocumentTools} from './focused-document-tools.ts';
import {DocumentToolSurface} from './DocumentToolSurface';

/** Shared strip, not a pane-local duplicate. Fresh registry reads follow
 * capability lifecycle; no fallback owner guessed from a file extension. */
export function DocumentToolsHost({blocked}:{blocked:boolean}){
 const {state}=useWorkspace(),{ready,registry}=useCapabilities();
 if(!ready)return null;
 const target=focusedDocumentTools(state,blocked,tab=>{
  const viewer=registry.resolveViewer(tab.extension);
  if(!viewer.ok)return false;
  const provider=registry.runtime.status(viewer.providerId);
  return provider?.status==='ACTIVE'&&provider.fileExtensions.includes(tab.extension);
 });
 if(!target)return null;
 const contributions=collectDocumentTools(registry.runtime,target.context);
 const model=projectDocumentTools(contributions,target.context);
 if(!model.menus.length&&!model.top.length)return null;
 // 03B wires a trusted execution adapter. Until then all commands are
 // presentation-only; never enable an inert action.
 return <DocumentToolSurface key={target.identity} model={model}/>;
}
