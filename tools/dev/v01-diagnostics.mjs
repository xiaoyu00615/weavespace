/** Read-only bounded local diagnostics. Never return raw response bodies or credentials. */
const url=port=>'http://127.0.0.1:'+port;
export async function probeDevEndpoint(port,path,timeoutMs=1000){
 const start=performance.now();
 const result=(state,extra={})=>({state,elapsedMs:Math.round(performance.now()-start),...extra});
 try{
  const r=await fetch(url(port)+path,{signal:AbortSignal.timeout(timeoutMs),redirect:'error',cache:'no-store'});
  if(!r.ok){await r.body?.cancel();return result('http-error',{httpStatus:r.status});}
  if(path==='/'){await r.body?.cancel();return result('ready');}
  if(!r.headers.get('content-type')?.toLowerCase().includes('application/json')){
   await r.body?.cancel();return result('invalid-response');
  }
  let b;try{b=await r.json();}catch(e){return result(e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':'invalid-response');}
  if(!b||typeof b!=='object'||Array.isArray(b)||b.status!=='APPLIED')return result('invalid-response');
  if(path==='/api/extensions/ai/availability'){
   return typeof b.available==='boolean'?result(b.available?'ready':'disabled'):result('invalid-response');
  }
  if(b.mode!=='live'||!['multi','legacy'].includes(b.workspaceMode))return result('invalid-response');
  if(b.workspaceMode!=='multi')return result('legacy');
  if(b.workspaceKey!==undefined&&(typeof b.workspaceKey!=='string'||!(/^[a-f0-9]{64}$/.test(b.workspaceKey))))return result('invalid-response');
  const diagnosticHistory=['ready','memory-only','degraded'].includes(b.diagnosticHistory)?b.diagnosticHistory:'unconfirmed';
  return result('ready',{workspaceKey:b.workspaceKey??null,diagnosticHistory});
 }catch(e){
  return result(e?.name==='TimeoutError'||e?.name==='AbortError'?'timeout':'unreachable');
 }
}
export function proxyStatus(host,shell){
 if(host.state!=='ready')return 'host-not-ready';
 if(shell.state!=='ready')return 'proxy-not-ready';
 if(host.workspaceKey!==shell.workspaceKey)return 'workspace-mismatch';
 return host.workspaceKey===null?'identity-not-available':'workspace-match';
}
export function publicProbe({workspaceKey,...publicFields}){return publicFields;}
export async function diagnoseDevEndpoints(hostPort,shellPort){
 const [host,proxy,ui,ai]=await Promise.all([
  probeDevEndpoint(hostPort,'/api/health'),probeDevEndpoint(shellPort,'/api/health'),
  probeDevEndpoint(shellPort,'/'),probeDevEndpoint(hostPort,'/api/extensions/ai/availability')
 ]);
 return {host,proxy,ui,ai,proxyStatus:proxyStatus(host,proxy)};
}
