export interface AiContextMessage {readonly role:'user'|'assistant';readonly content:string}
export interface AiContextPreview {
 readonly historyMessagesAvailable:number;
 readonly includedHistoryMessages:number;
 readonly omittedHistoryMessages:number;
 readonly draftIncluded:boolean;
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

/** RED scaffold: replaced after the shared selector tests are observed failing. */
export function selectAiContext(_history:readonly AiContextMessage[],_draft:string):AiContextSelection{
 return Object.freeze({messages:Object.freeze([]),preview:Object.freeze({
  historyMessagesAvailable:0,includedHistoryMessages:0,omittedHistoryMessages:0,draftIncluded:false,
  selectedMessages:0,historyBytes:0,draftBytes:0,totalBytes:0,maxMessages:AI_CONTEXT_MAX_MESSAGES,
  maxBytes:AI_CONTEXT_MAX_BYTES,remainingMessages:AI_CONTEXT_MAX_MESSAGES,remainingBytes:AI_CONTEXT_MAX_BYTES
 })});
}
