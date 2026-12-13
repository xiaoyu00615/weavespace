/** Internal image-aware context. No URL, path or renderer-provided historical bytes. */
import {selectAiContext,type AiContextBudget} from '../contracts/ai-context-selection.ts';
import type {SessionMessage} from '../storage/ai-session-transaction.ts';
import type {StoredTurnImages} from '../storage/ai-session-store.ts';
import {imageDigest,IMAGE_TURN_MAX_BYTES,type ImageInput} from '../storage/ai-image-attachment.ts';
import type {ModelMessage,ModelContentPart} from './model-service.ts';
export class ImageContextError extends Error{
 readonly code:'capability'|'image-context-limit'|'image-context-unavailable'|'image-context-conflict';
 constructor(code:ImageContextError['code']){super(code);this.code=code;}
}
function userMessage(content:string,images:readonly ImageInput[]):ModelMessage{
 if(!images.length)return {role:'user',content};
 const parts:ModelContentPart[]=[];
 if(content.length)parts.push({type:'text',text:content});
 for(const image of images)parts.push({type:'image',mimeType:image.mimeType,data:Uint8Array.from(image.data)});
 return {role:'user',content:parts};
}
export async function resolveImageContext(history:readonly SessionMessage[],draft:string,incoming:readonly ImageInput[],supportsImages:boolean,
 read:(revision:number)=>Promise<StoredTurnImages>,permit:()=>boolean,budget?:AiContextBudget):Promise<readonly ModelMessage[]>{
 const selected=selectAiContext(history,draft,budget).preview.includedHistoryMessages;
 const offset=history.length-selected;
 const tail=history.slice(offset);
 let count=incoming.length,bytes=incoming.reduce((n,x)=>n+x.data.byteLength,0);
 for(const row of tail){
  if(row.images?.length){
   if(row.role!=='user')throw new ImageContextError('image-context-conflict');
   count+=row.images.length;bytes+=row.images.reduce((n,x)=>n+x.bytes,0);
  }
 }
 if(count&&!supportsImages)throw new ImageContextError('capability');
 // Until the UI provides explicit image-context selection, reject excess rather than
 // silently strip images from selected messages.
 if(count>8||bytes>IMAGE_TURN_MAX_BYTES)throw new ImageContextError('image-context-limit');
 const result:ModelMessage[]=[];
 for(let i=0;i<tail.length;i++){
  if(!permit())throw new ImageContextError('image-context-unavailable');
  const row=tail[i],refs=row.images;
  if(!refs?.length){result.push({role:row.role,content:row.content});continue;}
  const restored=await read(offset+i+1);
  if(!permit())throw new ImageContextError('image-context-unavailable');
  if(restored.status!=='ready')throw new ImageContextError(restored.status==='unavailable'?'image-context-unavailable':'image-context-conflict');
  if(restored.images.length!==refs.length)throw new ImageContextError('image-context-conflict');
  const images=restored.images.map((x,j)=>{
   const ref=refs[j];
   if(x.reference.digest!==ref.digest||x.reference.mimeType!==ref.mimeType||x.reference.bytes!==ref.bytes||x.data.length!==ref.bytes||imageDigest(x.data)!==ref.digest)throw new ImageContextError('image-context-conflict');
   return {mimeType:ref.mimeType,data:x.data};
  });
  result.push(userMessage(row.content,images));
 }
 if(!permit())throw new ImageContextError('image-context-unavailable');
 result.push(userMessage(draft,incoming));
 return Object.freeze(result);
}
