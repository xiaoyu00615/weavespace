export interface AiContextMessage {readonly role:'user'|'assistant';readonly content:string}
export interface AiContextPreview {
 readonly historyMessagesAvailable:number;
 readonly includedHistoryMessages:number;
 readonly omittedHistoryMessages:number;
 readonly draftIncluded:boolean;
 /** Includes one reserved slot for the current prompt, even when the draft is empty. */
 readonly selectedMessages:number;
 readonly historyBytes:number;
 readonly draftBytes:number;
 readonly totalBytes:number;
 readonly maxMessages:number;
 readonly maxBytes:number;
 readonly remainingMessages:number;
 readonly remainingBytes:number;
}
export interface AiContextSelection {readonly messages:readonly AiContextMessage[];readonly preview:AiContextPreview}
export const AI_CONTEXT_MAX_MESSAGES=128;
export const AI_CONTEXT_MAX_BYTES=256*1024;
export const AI_CONTEXT_MAX_DRAFT_BYTES=64*1024;
export interface AiContextBudget {readonly maxMessages:number;readonly maxBytes:number;readonly maxDraftBytes:number}
export const AI_CONTEXT_DEFAULT_BUDGET:AiContextBudget=Object.freeze({maxMessages:AI_CONTEXT_MAX_MESSAGES,maxBytes:AI_CONTEXT_MAX_BYTES,maxDraftBytes:AI_CONTEXT_MAX_DRAFT_BYTES});
/** Accept only bounded local budgets; this does not change the session format. */
export function validateAiContextBudget(b:AiContextBudget):AiContextBudget{
 if(!b||typeof b!=='object'||!Number.isSafeInteger(b.maxMessages)||b.maxMessages<1||b.maxMessages>AI_CONTEXT_MAX_MESSAGES||!Number.isSafeInteger(b.maxBytes)||b.maxBytes<1||b.maxBytes>AI_CONTEXT_MAX_BYTES||!Number.isSafeInteger(b.maxDraftBytes)||b.maxDraftBytes<1||b.maxDraftBytes>AI_CONTEXT_MAX_DRAFT_BYTES||b.maxDraftBytes>b.maxBytes)throw new RangeError('Invalid local AI context budget');
 return Object.freeze({maxMessages:b.maxMessages,maxBytes:b.maxBytes,maxDraftBytes:b.maxDraftBytes});
}

function validUnicode(value:string):boolean{
 for(let i=0;i<value.length;i++){
  const c=value.charCodeAt(i);
  if(c>=0xd800&&c<=0xdbff){const next=value.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return false;}
  else if(c>=0xdc00&&c<=0xdfff)return false;
 }
 return true;
}
const encoder=new TextEncoder();
const byteLength=(value:string)=>encoder.encode(value).length;

/**
 * The one shared context selector used by Host send and Renderer preview.
 * History is chronological; newest messages are retained first, then returned chronologically.
 */
export function selectAiContext(history:readonly AiContextMessage[],draft:string,budget:AiContextBudget=AI_CONTEXT_DEFAULT_BUDGET):AiContextSelection{
 const {maxMessages,maxBytes,maxDraftBytes}=validateAiContextBudget(budget);
 if(!Array.isArray(history)||typeof draft!=='string'||!validUnicode(draft))throw new TypeError('Invalid AI context input');
 const draftBytes=byteLength(draft);
 if(draftBytes>maxDraftBytes)throw new RangeError('Draft exceeds the user-message byte limit');
 let historyBytes=0;
 const selected:AiContextMessage[]=[];
 for(let i=history.length-1;i>=0&&selected.length<maxMessages-1;i--){
  const message=history[i];
  if(!message||(message.role!=='user'&&message.role!=='assistant')||typeof message.content!=='string'||!validUnicode(message.content))
   throw new TypeError('Invalid AI history message');
  const size=byteLength(message.content);
  if(size>AI_CONTEXT_MAX_BYTES)throw new RangeError('History message exceeds the context byte limit');
  if(historyBytes+draftBytes+size>maxBytes)break;
  selected.unshift(Object.freeze({role:message.role,content:message.content}));
  historyBytes+=size;
 }
 const draftIncluded=draft.length>0;
 const messages=draftIncluded?[...selected,Object.freeze({role:'user' as const,content:draft})]:selected;
 const selectedMessages=selected.length+1;
 const totalBytes=historyBytes+draftBytes;
 return Object.freeze({
  messages:Object.freeze(messages),
  preview:Object.freeze({
   historyMessagesAvailable:history.length,includedHistoryMessages:selected.length,
   omittedHistoryMessages:history.length-selected.length,draftIncluded,selectedMessages,
   historyBytes,draftBytes,totalBytes,maxMessages,maxBytes,
   remainingMessages:Math.max(0,maxMessages-selectedMessages),
   remainingBytes:Math.max(0,maxBytes-totalBytes)
  })
 });
}
