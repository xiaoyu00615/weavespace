import {captureLayoutPresetShape,parseShape,type LayoutPresetShape} from '../state/layout-presets.ts';
import {listPanes} from '../state/layout-tree.ts';
import {isSafeRelativePath,isWorkspaceKey} from '../state/workspace-persistence.ts';
import {isBinaryPreviewExtension} from '../../../../packages/contracts/readonly-preview.ts';
import type {WorkspaceState} from '../state/types.ts';
import {resourcePaneScope,type ResourceAdmission} from './pane-resource-state.ts';
import {paneResourcesOf} from './workspace-resource-state.ts';
import type {PreferenceStorage} from '../preferences/workbench-preferences.ts';

export const RESOURCE_LAYOUT_PREFIX='ws:resource-layout:v1:';
const MAX_RECORD=32*1024;
interface SavedView{readonly slot:number;readonly path:string;readonly selected:boolean}
export interface ResourceLayoutRecord{
 readonly version:1;readonly workspaceKey:string;readonly projectId:string;
 readonly shape:LayoutPresetShape;readonly focus:number;readonly views:readonly SavedView[];
}
function exact(raw:unknown,keys:readonly string[]):raw is Record<string,unknown>{
 return !!raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(raw,k));
}
const safePath=(p:unknown):p is string=>isSafeRelativePath(p)&&!/[\u0000-\u001f\u007f:]/.test(p)&&isBinaryPreviewExtension(p.slice(p.lastIndexOf('.')).toLowerCase());
const projectKey=(p:unknown):p is string=>isSafeRelativePath(p)&&!/[/:\u0000-\u001f\u007f]/.test(p);
const leaves=(s:LayoutPresetShape):number=>s.type==='pane'?1:leaves(s.children[0])+leaves(s.children[1]);
export function resourceLayoutKey(state:WorkspaceState):string|null{
 return resourcePaneScope(state)&&isWorkspaceKey(state.workspaceKey)&&projectKey(state.activeProjectId)?RESOURCE_LAYOUT_PREFIX+state.workspaceKey+':'+encodeURIComponent(state.activeProjectId):null;
}
export function decodeResourceLayout(raw:string|null,workspaceKey:string,projectId:string):ResourceLayoutRecord|null{
 if(!raw||raw.length>MAX_RECORD||!isWorkspaceKey(workspaceKey)||!projectKey(projectId))return null;
 try{
  const v:unknown=JSON.parse(raw);
  if(!exact(v,['version','workspaceKey','projectId','shape','focus','views'])||v.version!==1||v.workspaceKey!==workspaceKey||v.projectId!==projectId)return null;
  const shape=parseShape(v.shape);if(!shape)return null;
  const n=leaves(shape),focus=v.focus;
  const slot=(x:unknown):x is number=>typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<n;
  if(!slot(focus)||!Array.isArray(v.views)||v.views.length<1||v.views.length>16)return null;
  const views:SavedView[]=[],keys=new Set<string>(),selected=new Set<number>();
  for(const item of v.views){
   if(!exact(item,['slot','path','selected'])||!slot(item.slot)||!safePath(item.path)||typeof item.selected!=='boolean')return null;
   const key=JSON.stringify([item.slot,item.path]);
   if(keys.has(key)||item.selected&&selected.has(item.slot))return null;
   keys.add(key);if(item.selected)selected.add(item.slot);
   views.push({slot:item.slot,path:item.path,selected:item.selected});
  }
  return {version:1,workspaceKey,projectId,shape,focus,views};
 }catch{return null;}
}
export function captureResourceLayout(state:WorkspaceState,admit:ResourceAdmission):ResourceLayoutRecord|null{
 if(!resourceLayoutKey(state))return null;
 const shape=captureLayoutPresetShape(state.layoutTree),groups=listPanes(state.layoutTree).map(p=>p.groupId),r=paneResourcesOf(state);
 if(!shape||!r.views.length||r.views.some(v=>!admit(v.reference)))return null;
 const raw={version:1,workspaceKey:state.workspaceKey,projectId:state.activeProjectId,shape,focus:groups.indexOf(state.focusedGroupId),
  views:r.views.map(v=>({slot:groups.indexOf(v.groupId),path:v.reference.path,selected:r.selected.some(a=>a.viewInstanceId===v.viewInstanceId)}))};
 return decodeResourceLayout(JSON.stringify(raw),state.workspaceKey!,state.activeProjectId!);
}
export function saveResourceLayout(storage:PreferenceStorage|null,state:WorkspaceState,admit:ResourceAdmission):boolean{
 try{const key=resourceLayoutKey(state),record=captureResourceLayout(state,admit);if(!storage||!key||!record)return false;
  storage.setItem(key,JSON.stringify(record));return true;
 }catch{return false;}
}
export function readResourceLayout(storage:PreferenceStorage|null,state:WorkspaceState):ResourceLayoutRecord|null{
 try{const key=resourceLayoutKey(state);return key&&storage?decodeResourceLayout(storage.getItem(key),state.workspaceKey!,state.activeProjectId!):null;}catch{return null;}
}
