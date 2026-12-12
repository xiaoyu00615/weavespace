import {agnesFlashAdapter,matchesAgnesFlash} from './agnes.ts';
import {openAiCompatibleAdapter,type ChatFrameAdapter} from './openai-compatible.ts';
/** Trusted built-in registry. Exact approved destination + wire model; no runtime plugin code,
 * arbitrary executable URL, credential access, provider-name inference, or fallback retry. */
export function resolveChatFrameAdapter(endpoint:URL,model:string):ChatFrameAdapter{
 return matchesAgnesFlash(endpoint,model)?agnesFlashAdapter:openAiCompatibleAdapter;
}
