import {useEffect,useRef,useState} from 'react';
import {createDiagnosticClient,type DiagnosticQuery} from '../client/diagnostic-client.ts';
import {createDiagnosticSession,type DiagnosticSessionState} from './diagnostic-session.ts';
import {useWorkspace} from '../state/WorkspaceContext.tsx';
import agnesManifest from '../../../../plugins/agnes-adapter/manifest.json';
const initial:DiagnosticQuery={source:'live',limit:100};
const labels:Record<DiagnosticSessionState['phase'],string>={idle:'尚未读取',loading:'正在读取',ready:'读取成功',invalid:'响应格式异常',denied:'工作区或会话身份未确认',stale:'游标失效，请重新读取',gap:'部分日志已淘汰，请重新读取',unavailable:'该来源暂不可用',network:'网络异常，可手动重试',cancelled:'读取已取消'};
/** Temporary functional bridge for 03B2. Full table/layout belongs to UI-01. */
export function HostDiagnosticQuery(){
 const {state,getState,subscribe}=useWorkspace();
 const key=JSON.stringify([state.mode,state.workspaceMode,state.workspaceKey]);
 const enabled=state.mode==='live'&&state.workspaceMode==='multi';
 const [view,setView]=useState<DiagnosticSessionState|null>(null);
 const [source,setSource]=useState<DiagnosticQuery['source']>('live');
 const [level,setLevel]=useState('');
 const [module,setModule]=useState('');
 const control=useRef<ReturnType<typeof createDiagnosticSession>|null>(null);
 useEffect(()=>{
  setView(null);
  if(!enabled)return;
  const same=()=>{const s=getState();return JSON.stringify([s.mode,s.workspaceMode,s.workspaceKey])===key;};
  let valid=true;
  const allowed=()=>valid&&same();
  const session=createDiagnosticSession(createDiagnosticClient({workspaceKey:state.workspaceKey,allowed,knownPluginIds:new Set([agnesManifest.id])}),initial,setView,allowed);
  control.current=session;setView(session.snapshot());
  const unsubscribe=subscribe(()=>{if(!same()){valid=false;session.invalidate();}});
  const timer=setInterval(()=>{const v=session.snapshot();if(v.query.source==='live'&&!v.paused&&v.phase==='ready')void session.next();},3000);
  return ()=>{valid=false;clearInterval(timer);unsubscribe();session.dispose();if(control.current===session)control.current=null;};
 },[key,enabled,getState,subscribe,state.workspaceKey]);
 function start(){control.current?.start({source,limit:100,...(level?{level}:{}),...(module?{module}:{})});}
 function changeSource(value:DiagnosticQuery['source']){control.current?.pause();setSource(value);}
 function changeLevel(value:string){control.current?.pause();setLevel(value);}
 function changeModule(value:string){control.current?.pause();setModule(value);}
 const dirty=!!view&&(view.query.source!==source||(view.query.level??'')!==level||(view.query.module??'')!==module);
 const blocked=dirty||!view||['idle','stale','gap','denied','loading'].includes(view.phase);
 return <section className="workbench-page__card" aria-label="Host 日志查询" data-host-diagnostic-query>
  <h2>Host 日志查询</h2>
  <p>仅当前托管 Host 的脱敏日志。实时与历史独立；历史可能尚未写入磁盘。进入页面不会自动查询。</p>
  {!enabled?<p data-host-diagnostic-state="disabled">当前不是实时多项目工作区。</p>:<>
   <div style={{display:'flex',flexWrap:'wrap',gap:8,alignItems:'center'}}>
    <label>来源 <select data-host-diagnostic-source value={source} onChange={e=>changeSource(e.target.value as DiagnosticQuery['source'])}><option value="live">实时</option><option value="history">历史</option></select></label>
    <label>级别 <select data-host-diagnostic-level value={level} onChange={e=>changeLevel(e.target.value)}>{['','DEBUG','INFO','WARN','ERROR'].map(v=><option key={v} value={v}>{v||'全部'}</option>)}</select></label>
    <label>模块 <select data-host-diagnostic-module value={module} onChange={e=>changeModule(e.target.value)}>{['','host','plugin','configuration','command','ai','file'].map(v=><option key={v} value={v}>{v||'全部'}</option>)}</select></label>
    <button className="chip" type="button" data-host-diagnostic-start onClick={start}>重新读取</button>
    {view?.query.source==='live'&&<button className="chip" type="button" data-host-diagnostic-pause disabled={dirty||!view||view.phase==='idle'||(view.paused&&blocked)} onClick={()=>view?.paused?control.current?.resume():control.current?.pause()}>{view?.paused?'继续':'暂停'}</button>}
    <button className="chip" type="button" data-host-diagnostic-next disabled={blocked||(view?.query.source==='history'&&!view.hasMore)} onClick={()=>void control.current?.next()}>{view?.query.source==='history'?'下一页':'立即刷新'}</button>
   </div>
   {view&&<div role="status" data-host-diagnostic-state={view.phase} data-paused={String(view.paused)}>
    <p>{labels[view.phase]}{dirty?' · 筛选条件已修改，请重新读取':''} · {view.rows.length} 条{view.truncated?' · 早期日志已淘汰':''}{view.clipped?' · 本页显示容量已淘汰 '+view.clipped+' 条':''}</p>
    {view.hasMore&&view.query.source==='history'&&view.phase==='ready'&&<p>可能还有历史记录，即使当前筛选页为空也可继续。</p>}
    {!dirty&&<div style={{maxHeight:'min(38vh,320px)',overflow:'auto'}}><ol style={{overflowWrap:'anywhere'}}>{view.rows.map((row,i)=><li key={i} data-host-diagnostic-row={row.event} data-run={row.runId}>{row.timestamp} · {row.level} · {row.module} · {row.event} {row.result??''}</li>)}</ol></div>}
   </div>}
  </>}
 </section>;
}
