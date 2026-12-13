
import {AI_DEFAULT_INPUT_LIMITS,draftFitsAiInput,type AiInputLimits} from '../../packages/contracts/ai-local-model-limits.ts';
import {AI_MODEL_PARAMETER_DEFAULTS} from '../../packages/contracts/ai-model-parameters.ts';
export const CURRENT_COMPOSER_INPUT_LIMIT=AI_MODEL_PARAMETER_DEFAULTS.maxInputChars;
export interface ComposerKeyboardInput {key:string;shiftKey?:boolean;ctrlKey?:boolean;altKey?:boolean;metaKey?:boolean;repeat?:boolean;isComposing?:boolean;keyCode?:number;defaultPrevented?:boolean}
export function composerKeyIntent(e:ComposerKeyboardInput,composing=false):'native'|'send'|'blocked'{
 if(e.key!=='Enter'||e.defaultPrevented||composing||e.isComposing||e.keyCode===229||e.shiftKey||e.altKey||e.metaKey)return 'native';
 return e.repeat?'blocked':'send';
}
export interface ComposerGate {draft:string;inputDisabled:boolean;sendDisabled:boolean;busy:boolean;composing:boolean;imageCount?:number;imagesAllowed?:boolean;inputLimits?:AiInputLimits}
export function canSubmitComposer(g:ComposerGate):boolean{
 return !g.inputDisabled&&!g.sendDisabled&&!g.busy&&!g.composing&&draftFitsAiInput(g.draft,g.inputLimits??AI_DEFAULT_INPUT_LIMITS)&&(g.draft.trim().length>0||(g.imageCount??0)>0)&&(!(g.imageCount??0)||g.imagesAllowed===true);
}
export function measureComposerHeight(scrollHeight:number,borderPixels:number,min=48,max=176):{height:number;overflow:boolean}{
 if(![scrollHeight,borderPixels,min,max].every(v=>Number.isFinite(v)&&v>=0)||min<1||max<min)return {height:48,overflow:false};
 const raw=Math.ceil(scrollHeight+borderPixels);
 return {height:Math.min(max,Math.max(min,raw)),overflow:raw>max};
}

/** Exact UTF-16 occupancy, not model tokens. No mutation or truncation of drafts. */
export function composerInputCapacity(draft:string,maxChars=CURRENT_COMPOSER_INPUT_LIMIT){
 if(!Number.isSafeInteger(maxChars)||maxChars<1)throw new RangeError('Invalid composer input limit');
 const used=draft.length;
 return {used,maxChars,fraction:Math.min(1,used/maxChars),near:used>=Math.ceil(maxChars*.9),over:used>maxChars};
}
