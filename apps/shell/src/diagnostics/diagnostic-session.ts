/** UI-independent state machine, no React, storage, timers or network globals.
 * Only explicit next/start/resume or caller-owned polling can advance a cursor.
 */
import type {DiagnosticEvent} from '../../../../packages/contracts/diagnostic-event.ts';
import type {DiagnosticClient,DiagnosticFailure,DiagnosticQuery} from '../client/diagnostic-client.ts';
export interface DiagnosticSessionState{
 readonly query:DiagnosticQuery;
 readonly phase:'idle'|'loading'|'ready'|DiagnosticFailure;
 readonly paused:boolean;
 readonly rows:readonly DiagnosticEvent[];
 readonly hasMore:boolean;
 readonly truncated:boolean;
 readonly clipped:number;
 readonly runId:string|null;
}
const MAX_ROWS=1000;
const empty=(query:DiagnosticQuery):DiagnosticSessionState=>({query,phase:'idle',paused:true,rows:[],hasMore:true,truncated:false,clipped:0,runId:null});
export function createDiagnosticSession(client:DiagnosticClient,initial:DiagnosticQuery,changed:(state:DiagnosticSessionState)=>void,allowed:()=>boolean){
 let state=empty(initial),cursor:string|null=null,pending:AbortController|null=null,disposed=false;
 const emit=(patch:Partial<DiagnosticSessionState>)=>{state={...state,...patch};if(!disposed)changed(state);};
 function cancel(){const old=pending;pending=null;old?.abort();}
 function invalidate(){
  cancel();client.reset();cursor=null;emit({...empty(state.query),phase:'denied'});
 }
 async function next(){
  if(disposed||pending||state.phase==='stale'||state.phase==='gap'||state.phase==='denied'||(state.query.source==='history'&&!state.hasMore))return;
  if(!allowed()){invalidate();return;}
  const op=new AbortController();pending=op;const query=state.query;
  emit({phase:'loading'});
  try{
   const page=await client.read(query,cursor,op.signal);
   if(disposed||pending!==op||op.signal.aborted)return;
   if(!allowed()){invalidate();return;}
   if(page.status!=='ready'){
    if(page.status==='denied'){invalidate();return;}
    emit({phase:page.status,paused:true});return;
   }
   if(state.runId&&state.runId!==page.runId){emit({phase:'stale',paused:true});return;}
   cursor=page.cursor;
   const live=query.source==='live';
   // Live cursor is forward-only; reverse each batch and prepend without
   // mutating row objects. History already arrives newest-to-older.
   const combined=live?[...page.rows].reverse().concat(state.rows):[...state.rows,...page.rows],overflow=Math.max(0,combined.length-MAX_ROWS);
   emit({phase:'ready',rows:Object.freeze(live?combined.slice(0,MAX_ROWS):combined.slice(overflow)),hasMore:page.hasMore,runId:page.runId,
    truncated:state.truncated||page.truncated,clipped:state.clipped+overflow});
  }catch{if(pending===op&&!disposed&&!op.signal.aborted)emit({phase:'network',paused:true});}
  finally{if(pending===op)pending=null;}
 }
 function pause(){if(disposed)return;cancel();emit({paused:true,...(state.phase==='loading'?{phase:state.runId?'ready' as const:'idle' as const}:{})});}
 function start(query:DiagnosticQuery){if(disposed)return;cancel();client.reset();cursor=null;emit({...empty(query),paused:query.source!=='live'});void next();}
 function resume(){if(disposed||['stale','gap','denied'].includes(state.phase))return;emit({paused:state.query.source!=='live'});void next();}
 return Object.freeze({snapshot:()=>state,start,next,pause,resume,invalidate,dispose(){disposed=true;cancel();client.reset();cursor=null;state=empty(state.query);}});
}
