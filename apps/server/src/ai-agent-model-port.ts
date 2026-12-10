/** Candidate Host-side protocol boundary, not yet connected to a DSH process.
 * No generic HTTP forwarding, model choice, tool execution or credentials in IPC.
 */
import {randomUUID} from 'node:crypto';
import type {createGlobalModelConfig} from '../../../packages/ai/global-model-config.ts';
import type {ModelMessage} from '../../../packages/ai/model-service.ts';
type Models=Pick<ReturnType<typeof createGlobalModelConfig>,'run'>;
export interface AgentModelBinding {
 readonly actorId:string;readonly projectId:string;readonly projectDataId:string;
 readonly sessionId:string;readonly runId:string;readonly profileId:string;
}
export interface AgentModelDeps {
 readonly models:Models;
 /** Host-owned live project/run authorization, never supplied by the worker. */
 readonly allow:(binding:AgentModelBinding)=>boolean;
 readonly signal:AbortSignal;
}
const denied=Object.freeze({status:'denied' as const});
const unavailable=Object.freeze({status:'unavailable' as const});
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const MAX_REQUESTS=8,MAX_TOTAL_INPUT=512*1024,MAX_TOTAL_OUTPUT=128*1024;
function messagesOf(value:unknown):{messages:readonly ModelMessage[];bytes:number}|null{
 if(!Array.isArray(value)||!value.length||value.length>128)return null;
 let bytes=0;const messages:ModelMessage[]=[];
 for(const m of value){
  if(!exact(m,['role','content'])||!(m.role==='user'||m.role==='assistant'||m.role==='system')||
   typeof m.content!=='string'||!m.content||Buffer.from(m.content).toString('utf8')!==m.content)return null;
  bytes+=Buffer.byteLength(m.content);if(bytes>256*1024)return null;
  messages.push(Object.freeze({role:m.role,content:m.content}));
 }
 return {messages:Object.freeze(messages),bytes};
}
export function createAgentModelPort(deps:AgentModelDeps,binding:AgentModelBinding){
 if(!['actorId','projectId','projectDataId','sessionId','runId','profileId'].every(k=>id(binding[k as keyof AgentModelBinding])))throw Error('invalid agent binding');
 const bound=Object.freeze({...binding}),grantId=randomUUID();
 const used=new Set<string>();let busy=false,closed=false,totalInput=0,totalOutput=0;
 const controller=new AbortController();
 const close=()=>{closed=true;controller.abort();deps.signal.removeEventListener('abort',close);};
 if(deps.signal.aborted)close();else deps.signal.addEventListener('abort',close,{once:true});
 const allowed=()=>{try{return !closed&&!controller.signal.aborted&&!deps.signal.aborted&&deps.allow(bound)===true;}catch{return false;}};
 return Object.freeze({
  grantId,
  close,
  async request(raw:unknown){
   if(!allowed()||busy||used.size>=MAX_REQUESTS||!exact(raw,['version','grantId','requestId','messages'])||
    raw.version!==1||raw.grantId!==grantId||!id(raw.requestId)||used.has(raw.requestId))return denied;
   const input=messagesOf(raw.messages);
   if(!input||totalInput+input.bytes>MAX_TOTAL_INPUT||totalOutput>=MAX_TOTAL_OUTPUT)return denied;
   // Consume request before transport. No automatic replay even if result unknown.
   used.add(raw.requestId);totalInput+=input.bytes;busy=true;
   let revoked=false;
   const check=()=>{const ok=allowed();if(!ok)revoked=true;return ok;};
   const call=new AbortController();
   const stop=()=>call.abort();
   controller.signal.addEventListener('abort',stop,{once:true});
   if(controller.signal.aborted)call.abort();
   const timer=setInterval(()=>{if(!check())call.abort();},100);
   try{
    if(!check())return denied;
    const result=await deps.models.run(bound.actorId,bound.profileId,input.messages,()=>{},call.signal,check);
    if(revoked||!check())return denied;
    if(result.status!=='completed'||typeof result.text!=='string')return unavailable;
    const size=Buffer.byteLength(result.text);
    if(size>65536||totalOutput+size>MAX_TOTAL_OUTPUT){close();return unavailable;}
    totalOutput+=size;
    return Object.freeze({status:'completed' as const,requestId:raw.requestId,text:result.text});
   }catch{return unavailable;}
   finally{clearInterval(timer);controller.signal.removeEventListener('abort',stop);call.abort();busy=false;}
  },
 });
}
