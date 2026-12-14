import type {WorkspaceState} from './types.ts';
import {captureOwnership,verifyOwnership} from './view-lifecycle.ts';
import {visibleGroupIds} from './workspace-view-groups.ts';
import {instanceOf} from './workspace-view-instances.ts';
import {relatedRasterPath,type RelatedResourceViewPort,type RelatedResourceSnapshot} from '../../../../packages/contracts/related-resource.ts';
import {createProjectPreviewController,fetchProjectPreview,type ProjectPreviewTarget} from './project-preview.ts';

type Read=typeof fetchProjectPreview;
export interface RelatedResourcePort{
 getState():WorkspaceState;
 /** Must observe every synchronous workspace commit AND viewer lifecycle change. */
 subscribe(listener:()=>void):()=>void;
 providerFor(extension:string):string|null;
 binaryAllowed(extension:string):boolean;
 read:Read;
}
interface ViewIdentity{docId:string;viewInstanceId:string;providerId:string}
function scope(state:WorkspaceState,identity:ViewIdentity,port:RelatedResourcePort){
 const tab=state.tabs.find(t=>t.docId===identity.docId),v=instanceOf(state.viewInstances,identity.viewInstanceId);
 const group=v?.groupId?state.viewGroups[v.groupId]:null;
 if(state.mode!=='live'||state.workspaceMode!=='multi'||state.navKey!=='projects'||!state.workspaceKey||!tab||tab.mode!=='live'||!tab.sessionId||!tab.projectId||
    state.activeProjectId!==tab.projectId||!state.projects.some(p=>p.projectId===tab.projectId&&p.status==='READY')||
    !v||v.docId!==tab.docId||!v.hostViewId||state.retiredViewIds.includes(v.hostViewId)||!v.groupId||!visibleGroupIds(state.layoutTree).includes(v.groupId)||
    group?.activeViewInstanceId!==v.viewInstanceId||group.mode!=='preview'||port.providerFor(tab.extension)!==identity.providerId)return null;
 const owner=captureOwnership(state,tab.docId,v.groupId);
 if(!owner||owner.lifecycle<=0)return null;
 return {owner,path:tab.path,extension:tab.extension,hostViewId:v.hostViewId,revision:tab.revision,buffer:tab.buffer};
}
/** Exact, already loaded tree entry only. No directory discovery, network or path-based fallback. */
export function resolveRelatedResource(state:WorkspaceState,projectId:string,documentPath:string,reference:string):ProjectPreviewTarget|null{
 const path=relatedRasterPath(documentPath,reference);
 if(!path||!state.workspaceKey)return null;
 const dir=path.slice(0,Math.max(0,path.lastIndexOf('/'))),extension=path.slice(path.lastIndexOf('.')).toLowerCase();
 const level=state.treeByProject[projectId]?.[dir];
 if(!level||level.dir!==dir||level.status!=='ready'||level.loadingMore)return null;
 const matches=level.entries.filter(n=>n.path===path);
 if(matches.length!==1)return null;
 const node=matches[0],anchor=level.anchors&&Object.hasOwn(level.anchors,path)?level.anchors[path]:null;
 if(node.kind!=='file'||node.extension!==extension||node.hidden||node.hiddenBy||!anchor||!/^[a-f0-9]{32}$/.test(anchor)||node.anchor!==anchor)return null;
 return {projectId,workspaceKey:state.workspaceKey,path,extension,anchor};
}
/** A single view/source/provider-scoped reader. No raw token or arbitrary URL leaves the host.
 * At most one pending/retained byte array. Scope invalidation is permanent (including ABA).
 */
export function createRelatedResourceReader(port:RelatedResourcePort,identity:ViewIdentity){
 const id={...identity},initial=scope(port.getState(),id,port);
 let revoked=!initial,disposed=false,reference:string|null=null,serial=0;
 function valid(){
  if(revoked||disposed||!initial)return false;
  const state=port.getState(),now=scope(state,id,port);
  return !!now&&verifyOwnership(initial.owner,state).owned&&now.owner.groupId===initial.owner.groupId&&
   now.path===initial.path&&now.extension===initial.extension&&now.hostViewId===initial.hostViewId&&now.revision===initial.revision&&now.buffer===initial.buffer;
 }
 const resolve=(raw:string)=>valid()&&initial?.owner.projectId?resolveRelatedResource(port.getState(),initial.owner.projectId,initial.path,raw):null;
 const controller=createProjectPreviewController(port.read,target=>{
  const current=reference===null?null:resolve(reference);
  return !!current&&port.binaryAllowed(target.extension)&&current.projectId===target.projectId&&current.workspaceKey===target.workspaceKey&&current.path===target.path&&current.anchor===target.anchor&&current.extension===target.extension;
 });
 const stop=port.subscribe(()=>{
  if(!valid()){revoked=true;controller.close();}
  else controller.invalidate();
 });
 return {
  getState:controller.getState,subscribe:controller.subscribe,
  async open(raw:string){
   const ticket=++serial;controller.close();reference=null;
   const target=resolve(raw);
   if(!target||!port.binaryAllowed(target.extension))return false;
   reference=raw;await controller.open(target);
   return ticket===serial&&controller.getState()?.status==='ready'&&reference===raw;
  },
  close(){serial++;reference=null;controller.close();},
  dispose(){if(disposed)return;disposed=true;serial++;reference=null;stop();controller.close();},
 };
}

/** Stable external-store snapshot without leaking the internal target or anchor. */
export function projectRelatedResourceReader(reader:ReturnType<typeof createRelatedResourceReader>):RelatedResourceViewPort{
 let reference:string|null=null,last:ReturnType<typeof reader.getState>=null,snapshot:RelatedResourceSnapshot|null=null;
 return Object.freeze({
  getState(){
   const state=reader.getState();
   if(!state||reference===null){last=null;snapshot=null;return null;}
   if(last!==state){
    last=state;snapshot=Object.freeze({reference,status:state.status,...(state.status==='ready'&&state.bytes?{bytes:state.bytes}:{})});
   }
   return snapshot;
  },
  subscribe:reader.subscribe,
  open(raw:string){reference=raw;return reader.open(raw);},
  close(){reference=null;last=null;snapshot=null;reader.close();},
 });
}
