import {agnesFlashPolicy,matchesAgnesFlash} from './agnes.ts';
import {openAiCompatiblePolicy,type ChatFramePolicy} from './openai-compatible.ts';
/** Trusted built-in registry. Exact approved destination + wire model; no runtime plugin code,
 * arbitrary executable URL, credential access, provider-name inference, or fallback retry. */
export function resolveChatFramePolicy(endpoint:URL,model:string):ChatFramePolicy{
 return matchesAgnesFlash(endpoint,model)?agnesFlashPolicy:openAiCompatiblePolicy;
}
