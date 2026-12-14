import type {ResourceOpenPlacement} from '../../../../packages/contracts/resource-view.ts';
import type {ProjectPreviewTarget} from '../state/project-preview.ts';
import {useWorkspace} from '../state/WorkspaceContext';
import {useProjectPreview} from '../state/ProjectPreviewContext';
import {useResourcePanes} from './ResourcePaneContext';
import {layoutPaneCount,MAX_LAYOUT_PANES} from '../state/layout-tree.ts';

export function ResourceOpenActions({target,ready}:{target:ProjectPreviewTarget;ready:boolean}){
 const resources=useResourcePanes(),preview=useProjectPreview(),{state,getState,dispatch}=useWorkspace();
 const full=layoutPaneCount(state.layoutTree)>=MAX_LAYOUT_PANES;
 const open=(placement:Exclude<ResourceOpenPlacement,'single'>)=>{
  if(resources.open(target,getState().focusedGroupId,placement))preview.close();
  else dispatch({type:'NOTICE',message:'无法打开只读资源窗格，请检查授权、窗格上限及资源预算。'});
 };
 return <>
  <button className="chip chip--tiny" type="button" disabled={!ready} onClick={()=>open('current-pane')}>在当前窗格打开</button>
  <button className="chip chip--tiny" type="button" disabled={!ready||full} onClick={()=>open('right')}>向右打开</button>
  <button className="chip chip--tiny" type="button" disabled={!ready||full} onClick={()=>open('below')}>向下打开</button>
 </>;
}
