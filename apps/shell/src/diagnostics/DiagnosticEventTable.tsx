import {useLayoutEffect,useRef,useState} from 'react';
import type {DiagnosticEvent} from '../../../../packages/contracts/diagnostic-event.ts';
export const MODULE_LABEL:Record<string,string>={host:'Host',shell:'界面',plugin:'插件',configuration:'配置',command:'文档命令',ai:'AI 请求',file:'文件操作'};
const EVENT_LABEL:Record<string,string>={
 HOST_STARTING:'Host 启动中',HOST_READY:'Host 就绪',HOST_START_FAILED:'Host 启动失败',HOST_STOPPING:'Host 停止中',HOST_STOPPED:'Host 已停止',HOST_STOP_FAILED:'Host 停止失败',
 SHELL_READY:'界面就绪',NAVIGATION_CHANGED:'导航切换',PLUGIN_REGISTERED:'插件注册',PLUGIN_BLOCKED:'插件依赖受限',PLUGIN_ACTIVATED:'插件启用',PLUGIN_FAILED:'插件失败',PLUGIN_DEACTIVATE_BLOCKED:'插件停用受限',PLUGIN_DEACTIVATED:'插件停用',PLUGIN_DEACTIVATE_FAILED:'插件停用失败',PLUGIN_CHANGE_RESULT:'插件启停结果',CONFIG_APPROVAL:'配置审批',CONFIG_SAVE_RESULT:'配置保存结果',CONFIG_MODE_RESULT:'审批模式结果',COMMAND_REJECTED:'命令拒绝',COMMAND_COMPLETED:'命令结果',COMMAND_DEDUPLICATED:'命令去重',AI_REQUEST_RESULT:'AI 请求结果',FILE_OPERATION_RESULT:'文件操作结果',FILE_OPERATION_REPLAY:'文件操作重放'
};
const DETAILS=[['timestamp','时间（UTC）'],['level','级别'],['module','模块'],['event','事件代码'],['result','结果'],['runId','运行标识'],['traceId','追踪标识'],['operationId','操作标识'],['pluginId','插件标识'],['action','动作'],['commandType','文档命令'],['destination','导航目的地'],['errorCode','错误码'],['durationMs','耗时（ms）']] as const;
export function DiagnosticEventTable({rows,source,empty}:{rows:readonly DiagnosticEvent[];source:'host'|'shell';empty:string}){
 const [selected,setSelected]=useState<DiagnosticEvent|null>(null);
 const current=selected&&rows.includes(selected)?selected:null;
 // Stable object identity, not row position or content (equal events are valid).
 const identities=useRef(new WeakMap<DiagnosticEvent,number>()),serial=useRef(0),scroll=useRef<HTMLDivElement|null>(null);
 const anchor=useRef<{id:string;offset:number}|null>(null),atTop=useRef(true);
 const occurrences=new Map<number,number>();
 const keyed=rows.map(row=>{let id=identities.current.get(row);if(id===undefined){id=++serial.current;identities.current.set(row,id);}const n=occurrences.get(id)??0;occurrences.set(id,n+1);return {row,key:id+'-'+n};});
 function remember(){const el=scroll.current;if(!el)return;atTop.current=el.scrollTop<=2;anchor.current=null;if(atTop.current)return;
  const top=el.getBoundingClientRect().top;for(const tr of el.querySelectorAll<HTMLTableRowElement>('tbody tr')){const r=tr.getBoundingClientRect();if(r.bottom>top){anchor.current={id:tr.dataset.diagnosticRowKey!,offset:r.top-top};break;}}
 }
 useLayoutEffect(()=>{const el=scroll.current;if(!el)return;if(atTop.current)el.scrollTop=0;else if(anchor.current){const tr=Array.from(el.querySelectorAll<HTMLTableRowElement>('tbody tr')).find(t=>t.dataset.diagnosticRowKey===anchor.current?.id);if(tr)el.scrollTop+=tr.getBoundingClientRect().top-el.getBoundingClientRect().top-anchor.current.offset;}remember();},[rows]);
 return <div className="diag-results" data-diagnostic-results>
  <div className="diag-table-scroll" ref={scroll} onScroll={remember} style={{overflowAnchor:'none'}} tabIndex={0} aria-label="日志记录列表">
   <table className="diag-table"><thead><tr><th>时间（UTC）</th><th>级别</th><th>模块</th><th>事件</th><th>结果</th></tr></thead>
    <tbody>{keyed.map(({row,key})=><tr key={key} data-diagnostic-row-key={key} data-selected={current===row||undefined}
     {...(source==='host'?{'data-host-diagnostic-row':row.event}:{'data-shell-diagnostic-event':row.event,'data-source':row.source,'data-destination':row.destination,'data-plugin-id':row.pluginId,'data-action':row.action,'data-result':row.result})} data-run={row.runId}>
      <td className="diag-mono">{row.timestamp.slice(0,10)}<small>{row.timestamp.slice(11,23)}</small></td><td><span className="diag-level" data-level={row.level}>{row.level}</span></td><td>{MODULE_LABEL[row.module]??row.module}</td>
      <td><button type="button" className="diag-event-button" aria-pressed={current===row} data-diagnostic-event-detail onClick={()=>setSelected(row)}>{EVENT_LABEL[row.event]??row.event}<small>{row.action??row.commandType??row.pluginId??row.event}</small></button></td><td className="diag-mono">{row.result??'—'}</td>
     </tr>)}</tbody>
   </table>
   {rows.length===0&&<p className="diag-empty">{empty}</p>}
  </div>
  <aside className="diag-detail" aria-label="日志详情" data-diagnostic-detail>
   <div className="diag-detail-head"><h3>事件详情</h3>{current&&<button className="chip" type="button" onClick={()=>setSelected(null)}>关闭</button>}</div>
   {current?<><p className="diag-detail-title">{EVENT_LABEL[current.event]??current.event}</p><p className="diag-muted">{source==='host'?'Host 观察记录':'本页界面观察记录'}</p><dl>{DETAILS.map(([key,label])=>current[key]!==undefined?<div key={key}><dt>{label}</dt><dd>{String(current[key])}</dd></div>:null)}</dl></>:<p className="diag-muted">选择表格中的事件查看脱敏详情。</p>}
  </aside>
 </div>;
}
