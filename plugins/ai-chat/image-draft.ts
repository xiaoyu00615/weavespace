import {AI_IMAGE_INPUT_MAX_COUNT,AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,isAiImageMime,type AiImageWire} from '../../packages/contracts/ai-image-input.ts';
const bytes=(p:AiImageWire)=>p.base64.length/4*3-(p.base64.endsWith('==')?2:p.base64.endsWith('=')?1:0);
export async function readDraftImages(files:readonly File[],existing:readonly AiImageWire[]):Promise<readonly AiImageWire[]>{
 if(!files.length)return existing;
 if(files.length+existing.length>AI_IMAGE_INPUT_MAX_COUNT)throw Error('每条消息最多添加 4 张图片');
 let total=existing.reduce((n,p)=>n+bytes(p),0);
 for(const f of files){
  if(!isAiImageMime(f.type))throw Error('请选择 PNG、JPEG 或 WebP 图片');
  if(f.size<1||f.size>AI_IMAGE_INPUT_MAX_BYTES)throw Error('单张图片不得超过 5 MiB');
  total+=f.size;if(total>AI_IMAGE_INPUT_TOTAL_BYTES)throw Error('单条消息图片总量不得超过 10 MiB');
 }
 const result=[...existing];
 for(const file of files){
  const data=new Uint8Array(await file.arrayBuffer());
  if(data.length!==file.size||!isAiImageMime(file.type))throw Error('图片读取未确认');
  let binary='';for(let offset=0;offset<data.length;offset+=32768)binary+=String.fromCharCode(...data.subarray(offset,offset+32768));
  result.push(Object.freeze({mimeType:file.type,base64:btoa(binary)}));
 }
 return Object.freeze(result);
}

/** Only a pre-admission Host codec result warrants this specific message. */
export function imageCodecNotice(code:string|undefined):string|null{
 if(code==='webp-codec-unavailable')return '本机 WebP 解码组件不可用。图片尚未发送，草稿已保留；请手动替换为 PNG 或 JPEG 后再发送。';
 if(code==='webp-codec-unconfirmed')return '本机 WebP 解码能力未确认。图片尚未发送，草稿已保留；请手动替换为 PNG 或 JPEG 后再发送。';
 return null;
}
