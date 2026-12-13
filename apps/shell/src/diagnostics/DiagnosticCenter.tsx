import {useId,useState} from 'react';
import {useWorkspace} from '../state/WorkspaceContext';
import {useCapabilities} from '../capabilities/CapabilityContext';
import {HostDiagnosticQuery} from './HostDiagnosticQuery.tsx';
import {LocalDiagnosticSnapshot} from './LocalDiagnosticSnapshot.tsx';
import {LocalConnectionCheck} from './DiagnosticConnection.tsx';
import './diagnostic-center.css';

const tabs=[{key:'overview',label:'概览'},{key:'live',label:'实时日志'},{key:'history',label:'历史记录'},{key:'shell',label:'界面与插件'}] as const;
type Tab=typeof tabs[number]['key'];
export function DiagnosticCenter(){
 const {state}=useWorkspace(),{ready,registry}=useCapabilities(),[tab,setTab]=useState<Tab>('overview'),id=useId();
 const key=JSON.stringify([state.mode,state.workspaceMode,state.workspaceKey]);
 const plugins=ready?registry.list():[];
 const available=state.projects.filter(p=>p.status==='READY').length;
 const unavailable=state.projects.filter(p=>p.status==='UNAVAILABLE').length;
 const active=plugins.filter(p=>p.status==='ACTIVE').length;
 const issues=plugins.filter(p=>['FAILED','QUARANTINED','BLOCKED_DEPENDENCY','DENIED_PERMISSION'].includes(p.status)).length;
 return <div className="diag-center">
  <div className="diag-tabs" role="tablist" aria-label="诊断分类">
   {tabs.map((t,i)=><button key={t.key} id={id+'-'+t.key} type="button" role="tab" aria-selected={tab===t.key} aria-controls={id+'-panel'} tabIndex={tab===t.key?0:-1} data-diagnostic-tab={t.key}
    onClick={()=>setTab(t.key)} onKeyDown={e=>{let n=e.key==='ArrowRight'?(i+1)%tabs.length:e.key==='ArrowLeft'?(i+tabs.length-1)%tabs.length:e.key==='Home'?0:e.key==='End'?tabs.length-1:-1;if(n<0)return;e.preventDefault();setTab(tabs[n].key);document.getElementById(id+'-'+tabs[n].key)?.focus();}}>{t.label}</button>)}
  </div>
  <div className={'diag-content diag-content--'+tab} role="tabpanel" id={id+'-panel'} aria-labelledby={id+'-'+tab} tabIndex={0}>
   {tab==='overview'?<div className="diag-overview">
    <div className="diag-metrics">
     <section><span>工作模式</span><strong>{state.mode==='live'?'真实文件':'演示'}</strong><small>{state.workspaceMode==='multi'&&state.mode==='live'?'托管多项目':'非托管多项目'}</small></section>
     <section><span>可用项目</span><strong>{available} <small>/ {state.projects.length}</small></strong><small>{unavailable} 个不可用</small></section>
     <section><span>已启用插件</span><strong>{ready?active:'—'} <small>/ {ready?plugins.length:'—'}</small></strong><small>{ready?issues+' 个异常或受限':'初始化中'}</small></section>
     <section><span>历史保留上限</span><strong>7 <small>天</small></strong><small>35 MiB · 实际容量未查询</small></section>
    </div>
    <LocalConnectionCheck key={key} workspaceKey={state.workspaceKey} live={state.mode==='live'&&state.workspaceMode==='multi'}/>
    <section className="workbench-page__card diag-guide"><h2>日志来源与隐私</h2><p>Host 实时日志仅在主动读取后刷新；历史记录是已确认写入本机的脱敏分段。界面和插件观察独立保留在当前页面内存，不上传，也不作为磁盘操作成功的证明。</p><div className="diag-actions"><button className="chip" onClick={()=>setTab('live')}>查看实时日志</button><button className="chip" onClick={()=>setTab('history')}>查看历史记录</button><button className="chip" onClick={()=>setTab('shell')}>查看插件观察</button></div></section>
   </div>:tab==='shell'?(ready&&registry.diagnostics?<LocalDiagnosticSnapshot diagnostics={registry.diagnostics}/>:<p className="diag-empty">界面观察尚未就绪。</p>):<HostDiagnosticQuery key={key+'-'+tab} source={tab}/>}
  </div>
 </div>;
}
