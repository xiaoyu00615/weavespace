import {isUsageTail,createChatFrameParser,type ChatFrameAdapter,type ChatFramePolicy} from '../../packages/ai/adapters/openai-compatible.ts';
import {AI_MODEL_ADAPTER_CAPABILITY,type ChatAdapterContribution} from '../../packages/ai/adapters/registry.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
const policy:ChatFramePolicy=Object.freeze({id:'agnes-3.0-flash',acceptUsageTail:isUsageTail});
const adapter:ChatFrameAdapter=Object.freeze({id:policy.id,createParser:()=>createChatFrameParser(policy)});
/** Verified matching only; no network, credential or filesystem port. */
export const agnesContribution:ChatAdapterContribution=Object.freeze({
 adapter,
 matches(endpoint:string,model:string){
  const u=new URL(endpoint);
  return u.protocol==='https:'&&u.port===''&&u.pathname==='/v1/chat/completions'&&
   ['apihub.agnes-ai.com','apihub.agnes-ai.cn','api.agnes-ai.cn'].includes(u.hostname)&&model==='agnes-3.0-flash';
 }
});
export function createAgnesAdapterModule():PluginModule{
 return {capabilities:{[AI_MODEL_ADAPTER_CAPABILITY]:agnesContribution}};
}
