import {useEffect,useRef,useState} from 'react';
import {createDiagnosticClient,type DiagnosticQuery} from '../client/diagnostic-client.ts';
import {createDiagnosticSession,type DiagnosticSessionState} from './diagnostic-session.ts';
import {createDiagnosticLiveLifecycle} from './diagnostic-live-lifecycle.ts';
import {useWorkspace} from '../state/WorkspaceContext.tsx';
import agnesManifest from '../../../../plugins/agnes-adapter/manifest.json';
import {DiagnosticEventTable} from './DiagnosticEventTable.tsx';
import {DiagnosticExportButton} from './DiagnosticExportButton.tsx';
import type {ExportSnapshot} from './diagnostic-export.ts';
const knownHostPlugins=new Set([agnesManifest.id]);
import {DiagnosticFilters} from './DiagnosticFilters.tsx';
import {buildDiagnosticQuery,emptyFilters,type FilterDraft} from './diagnostic-filter-model.ts';
const labels:Record<DiagnosticSessionState['phase'],string>={idle:'尚未读取',loading:'正在读取',ready:'读取成功',invalid:'响应格式异常',denied:'工作区或会话身份未确认',stale:'游标失效，请重新读取',gap:'部分日志已淘汰，请重新读取',unavailable:'该来源暂不可用',network:'网络异常，可手动重试',cancelled:'读取已取消'};

export function HostDiagnosticQuery({source}:{source:DiagnosticQuery['source']}){
 const {state,getState,subscribe}=useWorkspace();
 const key=JSON.stringify([state.mode,state.workspaceMode,state.workspaceKey]);
 const enabled=state.mode==='live'&&state.workspaceMode==='multi';
 const [view,setView]=useState<DiagnosticSessionState|null>(null);
 const [draft,setDraft]=useState<FilterDraft>(emptyFilters);
 const control=useRef<ReturnType<typeof createDiagnosticSession>|null>(null);
 const lifecycle=useRef<ReturnType<typeof createDiagnosticLiveLifecycle>|null>(null);
 useEffect(()=>{
  setView(null);
  if(!enabled)return;
  const same=()=>{const s=getState();return JSON.stringify([s.mode,s.workspaceMode,s.workspaceKey])===key;};
  let valid=true;const allowed=()=>valid&&same();
  const session=createDiagnosticSession(createDiagnosticClient({workspaceKey:state.workspaceKey,allowed,knownPluginIds:knownHostPlugins}),{source,limit:100},setView,allowed);
  control.current=session;setView(session.snapshot());
  const unsubscribe=subscribe(()=>{if(!same()){valid=false;session.invalidate();}});
  const live=createDiagnosticLiveLifecycle(session,()=>!document.hidden,allowed);lifecycle.current=live;
  document.addEventListener('visibilitychange',live.visibilityChanged);
  const timer=source==='live'?setInterval(live.tick,250):undefined;
  if(source==='live')live.start({source,limit:100});
  return ()=>{valid=false;if(timer!==undefined)clearInterval(timer);document.removeEventListener('visibilitychange',live.visibilityChanged);unsubscribe();session.dispose();if(control.current===session){control.current=null;lifecycle.current=null;}};
 },[key,enabled,getState,subscribe,state.workspaceKey,source]);
 const query=buildDiagnosticQuery(source,draft);
 const dirty=!!view&&JSON.stringify(query)!==JSON.stringify(view.query);
 const blocked=dirty||!view||['idle','stale','gap','denied','loading'].includes(view.phase);
 function change(k:keyof FilterDraft,v:string){lifecycle.current?.pause();setDraft(d=>({...d,[k]:v,...(k==='module'?{event:''}:{})}));}
 function reset(){lifecycle.current?.pause();setDraft(emptyFilters());}
 function exportSnapshot():ExportSnapshot|null{
  const s=getState(),current=control.current?.snapshot();
  if(JSON.stringify([s.mode,s.workspaceMode,s.workspaceKey])!==key||!enabled||!view||current!==view||dirty||view.phase!=='ready'||!view.rows.length)return null;
  return {source,rows:view.rows,partial:source==='live'||view.hasMore||view.truncated||view.clipped>0||Object.keys(view.query).length>2};
 }
 return <section className="diag-query" aria-label="Host 日志查询" data-host-diagnostic-query>
  <header className="diag-query-head"><div><h2>{source==='live'?'Host 实时日志':'Host 历史记录'}</h2><p>{source==='live'?'当前 Host 运行内存 · 自动监听 · 最新在上 · 后台暂停':'本机已确认写入的分段 · 手动分页 · 轮转时可能暂不可读'}</p></div><span className="diag-source-tag">{source==='live'?'实时':'历史'}</span></header>
  {!enabled?<p className="diag-empty" data-host-diagnostic-state="disabled">当前不是实时多项目工作区。返回项目并切换真实文件模式后再读取。</p>:<>
   <DiagnosticFilters draft={draft} change={change} reset={reset}/>
   <div className="diag-actions">
    <button className="diag-primary" type="button" data-host-diagnostic-start disabled={!query||!view} onClick={()=>{if(query)lifecycle.current?.start(query);}}>{dirty?'应用筛选':source==='live'?'重新连接':view?.phase==='idle'?'开始读取':'重新读取'}</button>
    {source==='live'&&<button className="chip" type="button" data-host-diagnostic-pause disabled={dirty||!view||['stale','gap','denied','invalid','network','unavailable','cancelled'].includes(view.phase)} onClick={()=>view?.paused?lifecycle.current?.resume():lifecycle.current?.pause()}>{view?.paused?'继续':'暂停'}</button>}
    <button className="chip" type="button" data-host-diagnostic-next disabled={blocked||(source==='history'&&!view?.hasMore)} onClick={()=>lifecycle.current?.refresh()}>{source==='history'?'下一页':'立即刷新'}</button>
    <DiagnosticExportButton count={!dirty&&view?.phase==='ready'?view.rows.length:0} read={exportSnapshot} knownPluginIds={knownHostPlugins}/>
    {!query&&<span role="alert">请检查时间范围或运行／追踪标识格式。</span>}
   </div>
   {view&&<><div className="diag-query-status" role="status" data-host-diagnostic-state={view.phase} data-paused={String(view.paused)}><span>{labels[view.phase]}{source==='live'&&view.phase==='ready'?(view.paused?' · 已暂停':view.hasMore?' · 正在追赶日志':' · 实时监听中'):''}{dirty?' · 筛选已修改，请重新读取':''}</span><span>{dirty?0:view.rows.length} 条{view.truncated?' · 早期日志已淘汰':''}{view.clipped?' · 显示上限已淘汰 '+view.clipped+' 条':''}</span></div>
    {source==='history'&&view.hasMore&&view.phase==='ready'&&<p className="diag-muted">可能还有历史记录；筛选页为空也可继续。</p>}
    <DiagnosticEventTable rows={dirty?[]:view.rows} source="host" empty={dirty?'应用筛选后显示记录':view.phase==='idle'?(source==='live'?'等待实时监听或继续读取':'点击开始读取，查看脱敏日志'):view.phase==='loading'?'正在读取…':'当前没有可显示的记录'}/>
   </>}
  </>}
 </section>;
}
