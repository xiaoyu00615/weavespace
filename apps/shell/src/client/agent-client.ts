import type {AgentClientPort,AgentStatus} from '../../../../packages/contracts/agent-client.ts';
import {createLiveClient,probeAiHostAvailability} from './client-api.ts';
function record(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Agent 响应异常');
 return value as Record<string,unknown>;
}
export function createAgentClient(allowed:()=>boolean=()=>false):AgentClientPort{
 const live=createLiveClient();
 function ensure(signal:AbortSignal){
  if(signal.aborted||!allowed())throw Error('Agent 仅在真实托管模式可用');
 }
 async function ensureHost(signal:AbortSignal){
  ensure(signal);
  if(!await probeAiHostAvailability())throw Error('Agent Host 扩展未启用');
  ensure(signal);
 }
 return Object.freeze({
  async projects(signal:AbortSignal){
   await ensureHost(signal);const list=await live.listProjects();ensure(signal);
   return list.filter(p=>p.status==='READY').map(p=>({projectId:p.projectId,name:p.name}));
  },
  async status(projectId:string,signal:AbortSignal):Promise<AgentStatus>{
   await ensureHost(signal);
   if(typeof projectId!=='string'||!projectId||projectId.length>128)throw Error('项目身份异常');
   const t=await fetch('/api/session-token',{signal,cache:'no-store'});
   const b=record(await t.json());ensure(signal);
   if(!t.ok||typeof b.token!=='string'||!b.token)throw Error('Host 未就绪');
   const r=await fetch('/api/extensions/ai/agent-status',{method:'POST',headers:{'content-type':'application/json','x-ws-token':b.token},body:JSON.stringify({projectId}),signal,cache:'no-store'});
   const v=record(await r.json());ensure(signal);
   // No optimistic readiness or permissive handling of unknown protocol versions.
   if(!r.ok||v.version!==1||v.engine!=='dsh'||v.state!=='blocked'||v.reason!=='isolation-unverified'||v.executionEnabled!==false)throw Error('Agent 状态未确认');
   return {version:1,engine:'dsh',state:'blocked',reason:'isolation-unverified',executionEnabled:false};
  },
 });
}
