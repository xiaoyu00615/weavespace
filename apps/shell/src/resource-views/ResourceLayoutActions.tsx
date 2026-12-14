import {useEffect,useRef,useState} from 'react';
import {useWorkspace} from '../state/WorkspaceContext';
import {useDocumentActions} from '../state/DocumentActionsContext';
import {useQuickFile} from '../state/QuickFileContext';
import {useProjectPreview} from '../state/ProjectPreviewContext';
import {getBrowserPreferenceStorage} from '../preferences/workbench-preferences.ts';
import {resourcePaneScope} from './pane-resource-state.ts';
import {paneResourcesOf} from './workspace-resource-state.ts';
import {readResourceLayout,saveResourceLayout} from './resource-layout-record.ts';
import {useResourcePanes} from './ResourcePaneContext';

function Actions(){
 const {state,getState}=useWorkspace(),actions=useDocumentActions(),resources=useResourcePanes(),quick=useQuickFile(),preview=useProjectPreview();
 const pending=useRef<AbortController|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 useEffect(()=>()=>{pending.current?.abort();pending.current=null;},[]);
 const hasViews=paneResourcesOf(state).views.length>0;
 const save=()=>{
  const s=getState(),verified=actions.openedOrderScope();
  setMessage(verified?.workspaceKey===s.workspaceKey&&saveResourceLayout(getBrowserPreferenceStorage(),s,resources.admitted)?
   '图片布局已保存（仅项目相对路径及窗格位置）。':'无法保存图片布局，请检查项目状态及资源授权。');
 };
 async function restore(){
  if(pending.current)return;
  const s=getState(),verified=actions.openedOrderScope(),record=readResourceLayout(getBrowserPreferenceStorage(),s);
  if(!verified||verified.workspaceKey!==s.workspaceKey||!record){setMessage('没有可用的图片布局记录，或工作区尚未就绪。');return;}
  const token=new AbortController();pending.current=token;setBusy(true);setMessage('');
  const allowed=()=>{const v=actions.openedOrderScope();return !!v&&v.workspaceKey===verified.workspaceKey&&v.epoch===verified.epoch&&v.identityRevision===verified.identityRevision;};
  try{
   const result=await resources.restoreLayout(record,allowed,token.signal);
   if(pending.current!==token)return;
   if(result==='opened'){quick.deactivate();preview.close();setMessage('图片布局已恢复。');}
   else setMessage('未恢复：请展开相关文件目录、检查授权和窗格预算；原布局保留。');
  }catch{if(pending.current===token)setMessage('恢复失败，原布局保留。');}
  finally{if(pending.current===token){pending.current=null;setBusy(false);}}
 }
 return <div className="resource-compare resource-layout-actions">
  <div className="resource-compare__actions">
   <button type="button" className="chip chip--tiny" disabled={busy||!hasViews} onClick={save}>保存图片布局</button>
   <button type="button" className="chip chip--tiny" disabled={busy||hasViews} onClick={()=>void restore()}>恢复图片布局</button>
   {busy&&<button type="button" className="chip chip--tiny" onClick={()=>pending.current?.abort()}>取消恢复</button>}
  </div>
  {message&&<p role="status">{message}</p>}
 </div>;
}
export function ResourceLayoutActions(){
 const {state}=useWorkspace(),scope=resourcePaneScope(state);
 return scope?<Actions key={scope}/>:null;
}
