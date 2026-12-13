import {openAiCompatibleAdapter,type ChatFrameAdapter} from './openai-compatible.ts';
import {ChatProtocolError} from './chat-protocol-error.ts';
export const AI_MODEL_ADAPTER_CAPABILITY='ai.model-adapter';
export interface ChatAdapterContribution {
 readonly adapter:ChatFrameAdapter;
 /** Optional data-only presentation; does not grant transport authority. */
 readonly visual?:unknown;
 /** Optional data-only defaults for the exact matched model; never authority or request parameters. */
 readonly parameterSuggestions?:unknown;
 matches(endpoint:string,model:string):boolean;
}
export type ChatAdapterResolver=(endpoint:URL,model:string)=>ChatFrameAdapter;
/** Trusted activated plugin contributions override built-ins. Conflicts are errors, not load order. */
export function resolveChatFrameAdapter(endpoint:URL,model:string,active:readonly ChatAdapterContribution[]=[]):ChatFrameAdapter{
 const matched=active.filter(c=>c.matches(endpoint.href,model));
 if(matched.length>1)throw new ChatProtocolError('SSE_ADAPTER_CONFLICT');
 return matched[0]?.adapter??openAiCompatibleAdapter;
}
