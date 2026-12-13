import {DIAGNOSTIC_EVENT_RULES,DIAGNOSTIC_RESULTS} from '../../../../packages/contracts/diagnostic-event.ts';
import type {DiagnosticQuery} from '../client/diagnostic-client.ts';
import {MODULE_LABEL} from './DiagnosticEventTable.tsx';
export type FilterDraft={level:string;module:string;event:string;result:string;runId:string;traceId:string;from:string;to:string};
export const emptyFilters=():FilterDraft=>({level:'',module:'',event:'',result:'',runId:'',traceId:'',from:'',to:''});
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export function buildDiagnosticQuery(source:DiagnosticQuery['source'],draft:FilterDraft):DiagnosticQuery|null{
 const q:DiagnosticQuery={source,limit:100};
 for(const k of ['level','module','event','result'] as const)if(draft[k])q[k]=draft[k];
 if(draft.runId){if(!new RegExp('^run-'+uuid+'$').test(draft.runId))return null;q.runId=draft.runId;}
 if(draft.traceId){if(!new RegExp('^trace-'+uuid+'$').test(draft.traceId))return null;q.traceId=draft.traceId;}
 for(const k of ['from','to'] as const)if(draft[k]){
  const date=new Date(draft[k]);if(!Number.isFinite(date.getTime()))return null;q[k]=date.toISOString();
 }
 if(q.from&&q.to&&q.from>q.to)return null;
 return q;
}
export function DiagnosticFilters({draft,change,reset}:{draft:FilterDraft;change:(k:keyof FilterDraft,v:string)=>void;reset:()=>void}){
 const events=Object.entries(DIAGNOSTIC_EVENT_RULES).filter(([,m])=>m!=='shell'&&(!draft.module||m===draft.module));
 return <div className="diag-filters">
  <div className="diag-filter-row">
   <label>级别<select data-host-diagnostic-level value={draft.level} onChange={e=>change('level',e.target.value)}>{['','DEBUG','INFO','WARN','ERROR'].map(v=><option key={v} value={v}>{v||'全部级别'}</option>)}</select></label>
   <label>模块<select data-host-diagnostic-module value={draft.module} onChange={e=>change('module',e.target.value)}>{['','host','plugin','configuration','command','ai','file'].map(v=><option key={v} value={v}>{MODULE_LABEL[v]||'全部模块'}</option>)}</select></label>
   <label>事件<select value={draft.event} onChange={e=>change('event',e.target.value)}><option value="">全部事件</option>{events.map(([v])=><option key={v} value={v}>{v}</option>)}</select></label>
   <label>结果<select value={draft.result} onChange={e=>change('result',e.target.value)}><option value="">全部结果</option>{DIAGNOSTIC_RESULTS.map(v=><option key={v}>{v}</option>)}</select></label>
   <button className="chip" type="button" onClick={reset}>清除筛选</button>
  </div>
  <details className="diag-advanced"><summary>高级筛选 · 时间与追踪标识</summary><div className="diag-filter-row">
   <label>起始时间（本地）<input type="datetime-local" value={draft.from} onChange={e=>change('from',e.target.value)}/></label>
   <label>结束时间（本地）<input type="datetime-local" value={draft.to} onChange={e=>change('to',e.target.value)}/></label>
   <label>运行标识<input value={draft.runId} maxLength={40} placeholder="run-…" onChange={e=>change('runId',e.target.value)} spellCheck={false} autoComplete="off"/></label>
   <label>追踪标识<input value={draft.traceId} maxLength={42} placeholder="trace-…" onChange={e=>change('traceId',e.target.value)} spellCheck={false} autoComplete="off"/></label>
  </div></details>
 </div>;
}
