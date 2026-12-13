/** The existing Logger with a bounded, projected sink.
 * No raw records are retained. No filesystem or renderer authority.
 * Memory history is per Host process; persistence is a separate storage gate.
 */
import {randomUUID} from 'node:crypto';
import {createLogger,type LogFields,type Logger} from './logger.ts';
import {createProjectedDiagnosticBuffer} from './diagnostic-buffer.ts';
import {createDiagnosticHistory,type DiagnosticHistory} from './diagnostic-history-store.ts';
import type {DiagnosticResult,DiagnosticEventName} from '../contracts/diagnostic-event.ts';
import {startMonotonic,runWithTrace,newOperationId} from './trace.ts';
const outcomes=Object.freeze({completed:'COMPLETED',failed:'FAILED',ready:'READY',conflict:'CONFLICT',busy:'BUSY',invalid:'INVALID',denied:'DENIED',unavailable:'UNAVAILABLE',unknown:'UNKNOWN',cancelled:'CANCELLED','approval-timeout':'APPROVAL_TIMEOUT','approval-unavailable':'APPROVAL_UNAVAILABLE'} as const);
export function diagnosticResult(status:string):DiagnosticResult{
 return Object.hasOwn(outcomes,status)?outcomes[status as keyof typeof outcomes]:'UNKNOWN';
}
export function createDiagnosticRecorder(knownPluginIds:readonly string[],options:{maxRecords?:number;maxBytes?:number;clock?:()=>Date}={}){
 const runId='run-'+randomUUID(),scope={runId,knownPluginIds:new Set(knownPluginIds)};
 const buffer=createProjectedDiagnosticBuffer(scope,options);
 let history:DiagnosticHistory|undefined;
 const logger=createLogger({module:'host',runId,clock:options.clock,sinks:[{name:'diagnostic-projected-memory',write(raw){const row=buffer.append(raw);if(row)try{history?.append(row);}catch{}}}]});
 return Object.freeze({runId,logger,snapshot:buffer.snapshot,indexedSnapshot:buffer.indexedSnapshot,health:buffer.health,
  historyReader:()=>history?.reader,
  attachHistory(next:DiagnosticHistory){
   if(history)throw Error('Diagnostic history already attached');
   history=next;for(const row of buffer.snapshot())next.append(row);
   return ()=>{if(history===next)history=undefined;};
  },
  createHistory(port:import('./diagnostic-history-store.ts').DiagnosticHistoryPort){return createDiagnosticHistory(port,runId,scope.knownPluginIds);}
 });
}
/** Observation cannot turn a successful business action into a failure. */
export function observeDiagnostic(logger:Logger|undefined,fields:LogFields):void{
 try{logger?.log(fields);}catch{/* No raw error output, no retry. */}
}
/** Preserve the actual result and rejection behavior of the observed action. */
export async function observeDiagnosticOperation<T>(logger:Logger|undefined,event:DiagnosticEventName,fields:Omit<LogFields,'event'>,action:()=>Promise<T>,result:(value:T)=>DiagnosticResult):Promise<T>{
 if(!logger)return action();
 const elapsed=startMonotonic(),operationId=newOperationId();
 return runWithTrace({runId:logger.runId,operationId},async()=>{
  try{
   const value=await action();
   let outcome:DiagnosticResult='UNKNOWN';try{outcome=result(value);}catch{/* observation only */}
   observeDiagnostic(logger,{...fields,event,level:outcome==='READY'||outcome==='APPROVED'||outcome==='COMPLETED'||outcome==='APPLIED'?'INFO':outcome==='FAILED'?'ERROR':'WARN',result:outcome,durationMs:elapsed()});
   return value;
  }catch(error){observeDiagnostic(logger,{...fields,event,level:'ERROR',result:'UNKNOWN',durationMs:elapsed()});throw error;}
 });
}
export async function observeHostStart<T>(logger:Logger,action:()=>Promise<T>):Promise<T>{
 const elapsed=startMonotonic();
 observeDiagnostic(logger,{event:'HOST_STARTING',result:'STARTING'});
 try{const value=await action();observeDiagnostic(logger,{event:'HOST_READY',result:'READY',durationMs:elapsed()});return value;}
 catch(error){observeDiagnostic(logger,{event:'HOST_START_FAILED',result:'FAILED',level:'ERROR',durationMs:elapsed()});throw error;}
}
export async function observeHostStop<T>(logger:Logger,action:()=>Promise<T>):Promise<T>{
 const elapsed=startMonotonic();
 observeDiagnostic(logger,{event:'HOST_STOPPING',result:'STOPPING'});
 try{const value=await action();observeDiagnostic(logger,{event:'HOST_STOPPED',result:'STOPPED',durationMs:elapsed()});return value;}
 catch(error){observeDiagnostic(logger,{event:'HOST_STOP_FAILED',result:'FAILED',level:'ERROR',durationMs:elapsed()});throw error;}
}
