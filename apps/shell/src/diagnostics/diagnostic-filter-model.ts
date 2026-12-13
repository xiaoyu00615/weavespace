/** Pure UI filter boundary; only allowlisted query fields cross into the client. */
import {DIAGNOSTIC_EVENT_RULES,DIAGNOSTIC_RESULTS} from '../../../../packages/contracts/diagnostic-event.ts';
import type {DiagnosticQuery} from '../client/diagnostic-client.ts';
export type FilterDraft={level:string;module:string;event:string;result:string;runId:string;traceId:string;from:string;to:string};
export const emptyFilters=():FilterDraft=>({level:'',module:'',event:'',result:'',runId:'',traceId:'',from:'',to:''});
const uuid='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
function localTime(value:string):string|null{
 // datetime-local is a local wall-clock value, not an arbitrary ISO/date parser.
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return null;
 const d=new Date(value);
 if(!Number.isFinite(d.getTime()))return null;
 const pad=(n:number)=>String(n).padStart(2,'0');
 const roundtrip=String(d.getFullYear()).padStart(4,'0')+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
 return roundtrip===value?d.toISOString():null;
}
export function buildDiagnosticQuery(source:DiagnosticQuery['source'],draft:FilterDraft):DiagnosticQuery|null{
 if(source!=='live'&&source!=='history')return null;
 if(draft.level&&!['DEBUG','INFO','WARN','ERROR'].includes(draft.level))return null;
 if(draft.module&&!['host','plugin','configuration','command','ai','file'].includes(draft.module))return null;
 if(draft.event&&(!Object.hasOwn(DIAGNOSTIC_EVENT_RULES,draft.event)||DIAGNOSTIC_EVENT_RULES[draft.event as keyof typeof DIAGNOSTIC_EVENT_RULES]==='shell'||draft.module&&DIAGNOSTIC_EVENT_RULES[draft.event as keyof typeof DIAGNOSTIC_EVENT_RULES]!==draft.module))return null;
 if(draft.result&&!(DIAGNOSTIC_RESULTS as readonly string[]).includes(draft.result))return null;
 const q:DiagnosticQuery={source,limit:100};
 for(const k of ['level','module','event','result'] as const)if(draft[k])q[k]=draft[k];
 if(draft.runId){if(!new RegExp('^run-'+uuid+'$').test(draft.runId))return null;q.runId=draft.runId;}
 if(draft.traceId){if(!new RegExp('^trace-'+uuid+'$').test(draft.traceId))return null;q.traceId=draft.traceId;}
 for(const k of ['from','to'] as const)if(draft[k]){const value=localTime(draft[k]);if(!value)return null;q[k]=value;}
 if(q.from&&q.to&&q.from>q.to)return null;
 return q;
}
