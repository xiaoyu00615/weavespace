import {useEffect,useState} from 'react';
import type {AgentClientPort,AgentProject,AgentStatus} from '../../../packages/contracts/agent-client.ts';
import './agent-panel.css';
export function AgentPanel({port}:{port:AgentClientPort}){
 const [projects,setProjects]=useState<readonly AgentProject[]>([]);
 const [project,setProject]=useState('');
 const [status,setStatus]=useState<AgentStatus|null>(null);
 const [loading,setLoading]=useState(true);
 const [notice,setNotice]=useState('');
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  setLoading(true);setNotice('');setStatus(null);setProjects([]);
  void port.projects(controller.signal).then(list=>{
   if(controller.signal.aborted)return;
   setProjects(list);setProject(old=>list.some(p=>p.projectId===old)?old:list[0]?.projectId??'');
  }).catch(()=>{if(!controller.signal.aborted){setProject('');setNotice('Agent 仅在已启用 AI Host 的真实托管项目中可用。');}})
  .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[port,refresh]);
 useEffect(()=>{
  setStatus(null);
  if(!project||loading)return;
  const controller=new AbortController();setNotice('');
  void port.status(project,controller.signal).then(s=>{if(!controller.signal.aborted)setStatus(s);})
   .catch(()=>{if(!controller.signal.aborted)setNotice('当前项目的 Agent 状态未确认或未授权。');});
  return()=>controller.abort();
 },[port,project,loading,refresh]);
 return <section className="ws-dsh-agent" aria-label="DSH Agent" data-execution="blocked">
  <header><div className="ws-dsh-agent__title"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="5" y="7" width="14" height="12" rx="3"/><path d="M12 3v4M2 12h3m14 0h3M9 12h.01M15 12h.01M9 16h6" strokeLinecap="round"/></svg><h2>DSH Agent</h2></div><button type="button" disabled={loading} aria-label="刷新 Agent 状态" title="刷新 Agent 状态" onClick={()=>setRefresh(x=>x+1)}><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M13 6A5 5 0 1 0 13 10M13 2v4H9"/></svg></button></header>
  <label>当前项目<select aria-label="Agent 项目" value={project} disabled={loading||!projects.length} onChange={e=>{setStatus(null);setProject(e.target.value);}}><option value="">选择项目</option>{projects.map(p=><option key={p.projectId} value={p.projectId}>{p.name}</option>)}</select></label>
  <div className="ws-dsh-agent__state" role="status">
   <div className="ws-dsh-agent__state-title"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z"/><path d="M12 8v5m0 3h.01" strokeLinecap="round"/></svg><strong>{status?'执行隔离尚未通过':loading?'正在读取项目':'执行功能未启用'}</strong></div>
   <p>{status?'Host 已确认：安全执行边界尚未验收完成。当前不会启动 Agent 或访问项目内容。':notice||'正在核验 Host 的实际能力状态。'}</p>
  </div>
  <dl className="ws-dsh-agent__capabilities"><div><dt>运行引擎</dt><dd>DeepSeek Harness</dd></div><div><dt>执行权限</dt><dd>未开放</dd></div><div><dt>文件修改</dt><dd>未开放</dd></div><div><dt>终端执行</dt><dd>未开放</dd></div></dl>
  <div className="ws-dsh-agent__empty"><h3>任务与审批</h3><p>尚无运行中的任务。待安全执行服务正式注册后才可发起任务和接收审批。</p></div>
  <footer>独立 Agent 插件 · 不使用普通聊天会话</footer>
 </section>;
}
