import {useState} from 'react';
import {useCapabilities} from '../capabilities/CapabilityContext';
import {useWorkspace} from '../state/WorkspaceContext';

const owner='weavespace.project-workbench';
/** No alternate business renderer, file operations, or automatic activation. */
export function ProjectWorkbenchRecovery({loading=false,failed=false,onRetry}:{loading?:boolean;failed?:boolean;onRetry():void}){
 const {registry}=useCapabilities(),{dispatch}=useWorkspace();
 const [pending,setPending]=useState(false),[notice,setNotice]=useState('');
 const registered=registry.list().some(p=>p.pluginId===owner&&p.protectedPage===true);
 async function retry(){
  if(pending)return;
  setPending(true);setNotice('');
  try{
   const result=await registry.setEnabled(owner,true);
   if(result.ok)onRetry();
   else setNotice(result.reason??'无法恢复工作台，请检查插件状态。');
  }catch{setNotice('无法恢复工作台，请检查插件状态。');}
  finally{setPending(false);}
 }
 return <main className="workbench-page" data-workbench-recovery="true" aria-label="项目工作台恢复">
  <div className="workbench-page__inner">
   <header className="workbench-page__header"><div><h1>项目工作台</h1><p role={loading?'status':'alert'}>{loading?'正在加载工作台…':failed?'工作台页面无法显示。':'工作台页面暂不可用。'}</p></div></header>
   <div className="workbench-page__body">
    {!loading&&<><p>可前往插件管理检查状态。恢复操作不会自动保存或修改文件。</p>
     <button type="button" onClick={()=>dispatch({type:'SET_NAV_KEY',key:'plugins'})}>前往插件管理</button>
     {registered&&<button type="button" disabled={pending} onClick={()=>void retry()}>{pending?'恢复中…':'重试工作台'}</button>}
     {notice&&<p role="status">{notice}</p>}</>}
   </div>
  </div>
 </main>;
}
