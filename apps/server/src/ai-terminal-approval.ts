import {randomUUID} from 'node:crypto';
import type {ProviderApprovalOutcome} from './ai-provider-native-approval.ts';
/** The parent launcher owns stdin; the renderer can never supply an approval response. */
export function approvePersonalInTerminal(remember:boolean,signal:AbortSignal):Promise<ProviderApprovalOutcome>{
 if(signal.aborted)return Promise.resolve(false);
 if(!process.connected||!process.send)return Promise.resolve('approval-unavailable');
 const id=randomUUID();
 return new Promise(resolve=>{
  let done=false;
  const finish=(value:ProviderApprovalOutcome)=>{
   if(done)return;done=true;clearTimeout(timer);process.off('message',receive);process.off('disconnect',disconnect);signal.removeEventListener('abort',cancel);
   if(process.connected)try{process.send?.({type:'ws-ai-mode-dismiss',id},()=>{});}catch{}
   resolve(value);
  };
  const receive=(value:unknown)=>{
   if(!value||typeof value!=='object')return;
   const m=value as {type?:unknown;id?:unknown;approved?:unknown};
   if(m.type==='ws-ai-mode-answer'&&m.id===id&&typeof m.approved==='boolean')finish(m.approved&&!signal.aborted);
  };
  const cancel=()=>finish(false),disconnect=()=>finish('approval-unavailable');
  const timer=setTimeout(()=>finish('approval-timeout'),60_000);
  process.on('message',receive);process.once('disconnect',disconnect);signal.addEventListener('abort',cancel,{once:true});
  if(signal.aborted){cancel();return;}
  try{process.send?.({type:'ws-ai-mode-request',id,remember},error=>{if(error)finish('approval-unavailable');});}catch{finish('approval-unavailable');}
 });
}
