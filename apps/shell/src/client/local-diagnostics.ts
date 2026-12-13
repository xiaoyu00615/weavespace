/** Explicit, read-only local health checks. Never requests a session token or provider. */
export type CheckState='ready'|'disabled'|'legacy'|'http-error'|'invalid-response'|'timeout'|'unreachable'|'cancelled';
export interface CheckResult {state:CheckState; elapsedMs:number; httpStatus?:number; workspaceKey?:string|null; diagnosticHistory?:'ready'|'memory-only'|'degraded'|'unconfirmed'}
export interface DiagnosticsResult {host:CheckResult; ai:CheckResult}
type Fetcher=typeof fetch;
export async function probeLocalHealth(path:'/api/health'|'/api/extensions/ai/availability',signal:AbortSignal,fetcher:Fetcher=fetch,timeoutMs=3000):Promise<CheckResult>{
 const start=performance.now();
 const result=(state:CheckState,extra:Partial<CheckResult>={}):CheckResult=>({state,elapsedMs:Math.round(performance.now()-start),...extra});
 const timeout=AbortSignal.timeout(timeoutMs);
 try{
  const response=await fetcher(path,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,timeout])});
  if(!response.ok){await response.body?.cancel();return result('http-error',{httpStatus:response.status});}
  if(!response.headers.get('content-type')?.toLowerCase().includes('application/json')){
   await response.body?.cancel();return result('invalid-response');
  }
  let raw:unknown;
  try{raw=await response.json();}catch{return result(signal.aborted?'cancelled':timeout.aborted?'timeout':'invalid-response');}
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return result('invalid-response');
  const b=raw as Record<string,unknown>;
  if(b.status!=='APPLIED')return result('invalid-response');
  if(path==='/api/extensions/ai/availability')return typeof b.available==='boolean'?result(b.available?'ready':'disabled'):result('invalid-response');
  if(b.mode!=='live'||!['multi','legacy'].includes(String(b.workspaceMode)))return result('invalid-response');
  if(b.workspaceMode==='legacy')return result('legacy');
  if(b.workspaceKey!==undefined&&(typeof b.workspaceKey!=='string'||!/^[a-f0-9]{64}$/.test(b.workspaceKey)))return result('invalid-response');
  const diagnosticHistory=b.diagnosticHistory==='ready'||b.diagnosticHistory==='memory-only'||b.diagnosticHistory==='degraded'?b.diagnosticHistory:'unconfirmed';
  return result('ready',{workspaceKey:(b.workspaceKey as string|undefined)??null,diagnosticHistory});
 }catch{return result(signal.aborted?'cancelled':timeout.aborted?'timeout':'unreachable');}
}
export async function checkLocalDiagnostics(signal:AbortSignal,fetcher:Fetcher=fetch):Promise<DiagnosticsResult>{
 const [host,ai]=await Promise.all([probeLocalHealth('/api/health',signal,fetcher),probeLocalHealth('/api/extensions/ai/availability',signal,fetcher)]);
 return {host,ai};
}
export function hostIdentityStatus(host:CheckResult,workspaceKey:string|null,live:boolean):'match'|'mismatch'|'unconfirmed'{
 if(!live||host.state!=='ready'||!host.workspaceKey||!workspaceKey)return 'unconfirmed';
 return host.workspaceKey===workspaceKey?'match':'mismatch';
}
