import type {PaneViewSubject,ResourceViewInstance} from '../../../../packages/contracts/resource-view.ts';
import {visibleGroupIds,groupOf} from '../state/workspace-view-groups.ts';
import {instanceOf} from '../state/workspace-view-instances.ts';
import {groupTabRows,type GroupTabRow} from '../state/group-tabs.ts';
import {resourcePaneScope,type PaneWorkspace,type PaneResourceState,type ResourceAdmission} from './pane-resource-state.ts';

export type ActivePaneSubject=PaneViewSubject&{readonly viewInstanceId:string;readonly groupId:string};
export type MixedPaneTab=
 | (GroupTabRow&{readonly kind:'document'})
 | {readonly kind:'readonly-resource';readonly viewInstanceId:string;readonly groupId:string;readonly title:string;readonly path:string;readonly active:boolean;readonly reference:ResourceViewInstance['reference']};
function visible(ws:PaneWorkspace,groupId:string){return ws.navKey==='projects'&&visibleGroupIds(ws.layoutTree).includes(groupId)&&!!groupOf(ws.viewGroups,groupId);}
function eligible(s:PaneResourceState,ws:PaneWorkspace,v:ResourceViewInstance,admit:ResourceAdmission){
 if(!s.scope||s.scope!==resourcePaneScope(ws)||v.reference.workspaceKey!==ws.workspaceKey||
 v.reference.projectId!==ws.activeProjectId||instanceOf(ws.viewInstances,v.viewInstanceId))return false;
 try{return admit(v.reference);}catch{return false;}
}
/** A stale resource selection must NOT silently authorize the underlying text.
 * Reconcile/close explicitly before selecting a fallback. */
export function activePaneSubject(s:PaneResourceState,ws:PaneWorkspace,groupId:string,admit:ResourceAdmission):ActivePaneSubject|null{
 if(!visible(ws,groupId))return null;
 const selected=s.selected.find(a=>a.groupId===groupId);
 if(selected){
  const v=s.views.find(v=>v.groupId===groupId&&v.viewInstanceId===selected.viewInstanceId);
  return v&&eligible(s,ws,v,admit)?{kind:'readonly-resource',reference:v.reference,groupId,viewInstanceId:v.viewInstanceId}:null;
 }
 const group=groupOf(ws.viewGroups,groupId);
 const id=group?.activeViewInstanceId;if(!id||!group?.viewInstanceIds.includes(id))return null;
 const v=instanceOf(ws.viewInstances,id);
 return v?.groupId===groupId&&ws.tabs.some(t=>t.docId===v.docId)?{kind:'document',docId:v.docId,groupId,viewInstanceId:id}:null;
}
/** Single focused-group authority; this is an additional UI gate, never a
 * substitute for captureEditSource/admission on the existing document path. */
export function focusedDocumentSubject(s:PaneResourceState,ws:PaneWorkspace,admit:ResourceAdmission){
 const v=activePaneSubject(s,ws,ws.focusedGroupId,admit);
 return v?.kind==='document'?v:null;
}
export function mixedPaneTabs(s:PaneResourceState,ws:PaneWorkspace,groupId:string,admit:ResourceAdmission):MixedPaneTab[]{
 if(!visible(ws,groupId))return [];
 const group=groupOf(ws.viewGroups,groupId);if(!group)return [];
 const active=activePaneSubject(s,ws,groupId,admit);
 const documents:MixedPaneTab[]=groupTabRows(group,ws.viewInstances,ws.tabs,ws.projects)
 .filter(row=>instanceOf(ws.viewInstances,row.viewInstanceId)?.groupId===groupId)
 .map(row=>({...row,kind:'document',active:active?.kind==='document'&&active.viewInstanceId===row.viewInstanceId}));
 const resources:MixedPaneTab[]=s.views.filter(v=>v.groupId===groupId&&eligible(s,ws,v,admit)).map(v=>({
  kind:'readonly-resource',viewInstanceId:v.viewInstanceId,groupId,title:v.reference.path.split(/[\\/]/).at(-1)||v.reference.path,
  path:v.reference.path,reference:v.reference,active:active?.kind==='readonly-resource'&&active.viewInstanceId===v.viewInstanceId,
 }));
 return [...documents,...resources];
}
