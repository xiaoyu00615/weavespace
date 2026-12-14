import {useState} from 'react';
import type {ShellDiagnostics} from './shell-diagnostics.ts';
import {DiagnosticEventTable,MODULE_LABEL} from './DiagnosticEventTable.tsx';
import {DiagnosticExportButton} from './DiagnosticExportButton.tsx';
export function LocalDiagnosticSnapshot({diagnostics}:{diagnostics:ShellDiagnostics}){
 const [snapshot,setSnapshot]=useState<ReturnType<ShellDiagnostics['snapshot']>>([]);
 const [health,setHealth]=useState<ReturnType<ShellDiagnostics['health']>|null>(null);
 const [level,setLevel]=useState(''),[module,setModule]=useState('');
 function refresh(){setSnapshot(diagnostics.snapshot());setHealth(diagnostics.health());}
 const rows=snapshot.filter(r=>(!level||r.level===level)&&(!module||r.module===module)).slice(-1000).reverse();
 return <section className="diag-query" aria-label="本页运行观察">
  <header className="diag-query-head"><div><h2>界面与插件观察</h2><p>本页内存快照 · 手动读取 · 不上传、不写入历史磁盘</p></div><span className="diag-source-tag">Shell</span></header>
  <div className="diag-filter-row">
   <label>级别<select value={level} onChange={e=>setLevel(e.target.value)}>{['','DEBUG','INFO','WARN','ERROR'].map(v=><option key={v} value={v}>{v||'全部级别'}</option>)}</select></label>
   <label>模块<select value={module} onChange={e=>setModule(e.target.value)}>{['','shell','plugin'].map(v=><option key={v} value={v}>{MODULE_LABEL[v]||'全部模块'}</option>)}</select></label>
   <button className="diag-primary" type="button" data-shell-diagnostic-refresh onClick={refresh}>读取当前观察</button>
   <DiagnosticExportButton count={rows.length} read={()=>health&&rows.length?{source:'shell',rows,partial:true}:null} knownPluginIds={diagnostics.exportPluginIds()}/>
  </div>
  {health&&<div className="diag-query-status" data-shell-diagnostic-snapshot><span>快照 {snapshot.length} 条 · 内存淘汰 {health.dropped} 条</span><span>显示 {rows.length} 条</span></div>}
  <DiagnosticEventTable rows={rows} source="shell" empty={health?'当前筛选无记录':'主动读取当前观察，查看导航和插件生命周期记录'}/>
 </section>;
}
