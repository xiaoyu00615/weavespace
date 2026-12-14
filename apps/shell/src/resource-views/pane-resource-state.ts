import {projectResourceReference,resourceRequestKey,type ResourceReference,type ResourceViewInstance} from '../../../../packages/contracts/resource-view.ts';
import {visibleGroupIds,groupOf} from '../state/workspace-view-groups.ts';
import {instanceOf} from '../state/workspace-view-instances.ts';
import type {WorkspaceState} from '../state/types.ts';
import {RESOURCE_VIEW_LIMITS} from './resource-budget.ts';

export type PaneWorkspace=Pick<WorkspaceState,'layoutTree'|'viewGroups'|'viewInstances'|'tabs'|'projects'|'focusedGroupId'|'mode'|'workspaceMode'|'workspaceKey'|'activeProjectId'|'navKey'>;
interface ResourceSelection {readonly groupId:string;readonly viewInstanceId:string}
export interface PaneResourceState {
 readonly scope:string|null;
 readonly serial:number;
 readonly views:readonly ResourceViewInstance[];
 readonly selected:readonly ResourceSelection[];
}
export type ResourceAdmission=(ref:ResourceReference)=>boolean;
export const emptyPaneResources=():PaneResourceState=>({scope:null,serial:0,views:[],selected:[]});
/** Scope is not a grant. Integration must clear on every identity/lifecycle
 * transition (including A→B→A) and subscribe to provider/Host revocation. */
export function resourcePaneScope(ws:PaneWorkspace):string|null{
 return ws.mode==='live'&&ws.workspaceMode==='multi'&&ws.navKey==='projects'&&ws.workspaceKey&&ws.activeProjectId&&
 ws.projects.some(p=>p.projectId===ws.activeProjectId&&p.status==='READY')
 ?JSON.stringify([ws.workspaceKey,ws.activeProjectId]):null;
}
function visible(ws:PaneWorkspace,groupId:string){return !!groupOf(ws.viewGroups,groupId)&&visibleGroupIds(ws.layoutTree).includes(groupId);}
function permitted(ws:PaneWorkspace,ref:ResourceReference,admit:ResourceAdmission){
 if(!resourcePaneScope(ws)||ref.workspaceKey!==ws.workspaceKey||ref.projectId!==ws.activeProjectId)return false;
 try{return admit(ref);}catch{return false;}
}
export function clearPaneResources(s:PaneResourceState):PaneResourceState{
 return {scope:null,serial:s.serial,views:[],selected:[]};
}
/** Never implicitly reopen. Dormant groups release resource views for now;
 * text instances and layout are untouched. Restoration is a later task. */
export function reconcilePaneResources(s:PaneResourceState,ws:PaneWorkspace,admit:ResourceAdmission):PaneResourceState{
 const scope=resourcePaneScope(ws);
 if(!scope||s.scope!==scope)return {...clearPaneResources(s),scope};
 const views=s.views.filter(v=>visible(ws,v.groupId)&&!instanceOf(ws.viewInstances,v.viewInstanceId)&&permitted(ws,v.reference,admit));
 const selected=s.selected.filter(a=>views.some(v=>v.groupId===a.groupId&&v.viewInstanceId===a.viewInstanceId));
 return views.length===s.views.length&&selected.length===s.selected.length?s:{...s,views,selected};
}
function select(s:PaneResourceState,v:ResourceViewInstance):PaneResourceState{
 return {...s,selected:[...s.selected.filter(a=>a.groupId!==v.groupId),{groupId:v.groupId,viewInstanceId:v.viewInstanceId}]};
}
export type ResourcePaneChange=
 | {readonly ok:true;readonly state:PaneResourceState;readonly viewInstanceId:string;readonly focusGroupId:string}
 | {readonly ok:false;readonly state:PaneResourceState;readonly code:'denied'|'view-limit'|'missing-view'};
export function openPaneResource(s:PaneResourceState,ws:PaneWorkspace,groupId:string,input:ResourceReference,admit:ResourceAdmission):ResourcePaneChange{
 s=reconcilePaneResources(s,ws,admit);
 const ref=input?.kind==='project-resource'?projectResourceReference(input):null;
 if(!ref||!visible(ws,groupId)||!permitted(ws,ref,admit))return {ok:false,state:s,code:'denied'};
 const existing=s.views.find(v=>v.groupId===groupId&&resourceRequestKey(v.reference)===resourceRequestKey(ref));
 if(existing)return {ok:true,state:select(s,existing),viewInstanceId:existing.viewInstanceId,focusGroupId:groupId};
 if(s.views.length>=RESOURCE_VIEW_LIMITS.views)return {ok:false,state:s,code:'view-limit'};
 let serial=s.serial,id:string;
 do{
  if(serial>=Number.MAX_SAFE_INTEGER)return {ok:false,state:s,code:'view-limit'};
  id='rv:'+ ++serial;
 }while(instanceOf(ws.viewInstances,id)||s.views.some(v=>v.viewInstanceId===id));
 const v:ResourceViewInstance=Object.freeze({kind:'readonly-resource',viewInstanceId:id,groupId,reference:ref});
 return {ok:true,state:select({...s,serial,views:[...s.views,v]},v),viewInstanceId:id,focusGroupId:groupId};
}
export function activatePaneResource(s:PaneResourceState,ws:PaneWorkspace,id:string,admit:ResourceAdmission):ResourcePaneChange{
 s=reconcilePaneResources(s,ws,admit);
 const v=s.views.find(v=>v.viewInstanceId===id);
 return v?{ok:true,state:select(s,v),viewInstanceId:id,focusGroupId:v.groupId}:{ok:false,state:s,code:'missing-view'};
}
/** Selecting a document is explicit; caller still uses existing activateView.
 * No host action is generated or authorized by this state transition. */
export function selectPaneDocument(s:PaneResourceState,ws:PaneWorkspace,groupId:string,id:string):PaneResourceState{
 const group=groupOf(ws.viewGroups,groupId),v=instanceOf(ws.viewInstances,id);
 if(!visible(ws,groupId)||!group?.viewInstanceIds.includes(id)||v?.groupId!==groupId||!ws.tabs.some(t=>t.docId===v.docId))return s;
 return {...s,selected:s.selected.filter(a=>a.groupId!==groupId)};
}
export function closePaneResource(s:PaneResourceState,id:string):PaneResourceState{
 const v=s.views.find(v=>v.viewInstanceId===id);if(!v)return s;
 const views=s.views.filter(v=>v.viewInstanceId!==id),active=s.selected.some(a=>a.viewInstanceId===id);
 const next={...s,views,selected:s.selected.filter(a=>a.viewInstanceId!==id)};
 if(!active)return next;
 const fallback=views.filter(r=>r.groupId===v.groupId).at(-1);
 return fallback?select(next,fallback):next;
}
