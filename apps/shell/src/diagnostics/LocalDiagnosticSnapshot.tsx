import {useState} from 'react';
import type {ShellDiagnostics} from './shell-diagnostics.ts';

/** Read-only, explicitly refreshed renderer observation. No Host request,
 * persistence, arbitrary text, test-global or plugin capability. */
export function LocalDiagnosticSnapshot({diagnostics}:{diagnostics:ShellDiagnostics}){
 const [snapshot,setSnapshot]=useState<ReturnType<ShellDiagnostics['snapshot']>>([]);
 const [count,setCount]=useState<number|null>(null);
 function refresh(){
  const rows=diagnostics.snapshot();
  setSnapshot(rows.slice(-40));setCount(rows.length);
 }
 return <section className="workbench-page__card" aria-label="本页运行观察">
  <h2>本页运行观察</h2>
  <p>仅当前页面内存中的脱敏记录，刷新或关闭页面后清空；不代表 Host 或磁盘操作结果。</p>
  <button className="chip" type="button" data-shell-diagnostic-refresh onClick={refresh}>读取当前观察</button>
  {count!==null&&<div data-shell-diagnostic-snapshot>
   <p>当前 {count} 条，显示最近 {snapshot.length} 条。</p>
   <ol>{snapshot.map((row,i)=><li key={i} data-shell-diagnostic-event={row.event} data-source={row.source} data-run={row.runId} data-destination={row.destination} data-plugin-id={row.pluginId} data-action={row.action} data-result={row.result}>
    {row.event} {row.destination??row.pluginId??''} {row.action??''} {row.result??''}
   </li>)}</ol>
  </div>}
 </section>;
}
