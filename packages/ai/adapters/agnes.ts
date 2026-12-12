import {isUsageTail,createChatFrameParser,type ChatFramePolicy,type ChatFrameAdapter} from './openai-compatible.ts';
/** Agnes 3.0 Flash uses the OpenAI-compatible SSE envelope.
 * No speculative tolerance: only documented usage-tail shape is accepted.
 * Future verified Agnes-specific differences belong here. */
export const agnesFlashPolicy:ChatFramePolicy=Object.freeze({id:'agnes-3.0-flash',acceptUsageTail:isUsageTail});
export function matchesAgnesFlash(endpoint:URL,model:string):boolean{
 return endpoint.protocol==='https:'&&endpoint.port===''&&endpoint.pathname==='/v1/chat/completions'&&
  ['apihub.agnes-ai.com','apihub.agnes-ai.cn','api.agnes-ai.cn'].includes(endpoint.hostname)&&model==='agnes-3.0-flash';
}

export const agnesFlashAdapter:ChatFrameAdapter=Object.freeze({id:agnesFlashPolicy.id,createParser:()=>createChatFrameParser(agnesFlashPolicy)});
