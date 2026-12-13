import {ModelServiceError} from '../model-service.ts';
import {ChatProtocolError} from './chat-protocol-error.ts';
import {parseProviderUsage,type ProviderUsage} from '../../contracts/ai-run-metrics.ts';
export type ChatFramePolicy={
 readonly id:string;
 readonly acceptUsageTail:(frame:Readonly<{choices?:unknown;usage?:unknown}>)=>boolean;
};
const counter=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
/** OpenAI Chat Completions: one usage-only chunk may follow stop before [DONE].
 * Metadata is discarded, never rendered or interpreted as commands. */
export function isUsageTail(frame:Readonly<{choices?:unknown;usage?:unknown}>):boolean{
 if(!Array.isArray(frame.choices)||frame.choices.length!==0||!frame.usage||typeof frame.usage!=='object'||Array.isArray(frame.usage))return false;
 const u=frame.usage as Record<string,unknown>;
 return parseProviderUsage(u)!==null;
}
export const openAiCompatiblePolicy:ChatFramePolicy=Object.freeze({id:'openai-compatible',acceptUsageTail:isUsageTail});
/** Per-request state, independent from transport and model configuration. */
export function createChatFrameParser(policy:ChatFramePolicy){
 let finished=false,done=false,tailSeen=false,reportedUsage:ProviderUsage|null=null;
 function parseFrame(raw:string):string|null{
    if(raw==='[DONE]'){
     if(!finished)throw new ChatProtocolError('SSE_DONE_BEFORE_STOP');
     done=true;return null;
    }

    let parsed:unknown;
    try{parsed=JSON.parse(raw);}catch{throw new ChatProtocolError('SSE_INVALID_JSON');}
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new ChatProtocolError('SSE_INVALID_FRAME');
    const frame=parsed as {error?:unknown;choices?:unknown;usage?:unknown};
    if(frame.error)throw new ChatProtocolError('SSE_REMOTE_ERROR');
    if(finished){
     if(!tailSeen&&policy.acceptUsageTail(frame)){tailSeen=true;reportedUsage=parseProviderUsage(frame.usage);return null;}
     throw new ChatProtocolError('SSE_FRAME_AFTER_STOP');
    }
    if(!Array.isArray(frame.choices)||frame.choices.length!==1)throw new ChatProtocolError('SSE_CHOICES');
    const choice=frame.choices[0] as {index?:unknown;delta?:unknown;finish_reason?:unknown};
    if(!choice||choice.index!==0||!choice.delta||typeof choice.delta!=='object'||Array.isArray(choice.delta))throw new ChatProtocolError('SSE_DELTA_SHAPE');
    const delta=choice.delta as Record<string,unknown>;
    if(Object.keys(delta).some(k=>k!=='role'&&k!=='content'&&k!=='reasoning_content'&&k!=='reasoning'))throw new ChatProtocolError('SSE_DELTA_FIELDS');
    if(
       (delta.reasoning_content!==undefined&&delta.reasoning_content!==null&&typeof delta.reasoning_content!=='string')||
       (delta.reasoning!==undefined&&delta.reasoning!==null&&typeof delta.reasoning!=='string')||
       (delta.role!==undefined&&delta.role!=='assistant')||
       (delta.content!==undefined&&delta.content!==null&&typeof delta.content!=='string'))throw new ChatProtocolError('SSE_DELTA_VALUE');
    if(choice.finish_reason==='length')throw new ModelServiceError('limit');
    if(choice.finish_reason==='stop')finished=true;
    else if(choice.finish_reason!==null&&choice.finish_reason!==undefined)throw new ChatProtocolError('SSE_FINISH_REASON');
    // Reasoning extensions are bounded by the existing wire/frame caps and discarded.
    // Only visible answer text is emitted; tool calls and unknown delta fields remain rejected.
    return typeof delta.content==='string'?delta.content:null;
   }

 return Object.freeze({parseFrame,isDone:()=>done,usage:()=>done?reportedUsage:null});
}
export interface ChatFrameAdapter {
 readonly id:string;
 createParser():{parseFrame(raw:string):string|null;isDone():boolean;usage():ProviderUsage|null};
}
export const openAiCompatibleAdapter:ChatFrameAdapter=Object.freeze({id:openAiCompatiblePolicy.id,createParser:()=>createChatFrameParser(openAiCompatiblePolicy)});
