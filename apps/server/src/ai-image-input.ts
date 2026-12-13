/** Host-only wire parser. Does not grant access, write files, or call a provider. */
import {AI_IMAGE_INPUT_PROTOCOL,AI_IMAGE_INPUT_MAX_COUNT,AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,isAiImageMime} from '../../../packages/contracts/ai-image-input.ts';
import {prepareImages,type ImageInput} from '../../../packages/storage/ai-image-attachment.ts';
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==keys.length)return null;
 const result:Record<string,unknown>=Object.create(null);
 for(const key of keys){const field=Object.getOwnPropertyDescriptor(value,key);if(!field||!field.enumerable||!('value' in field))return null;result[key]=field.value;}
 return result;
}
/** No data URL, remote URL, arbitrary path, extra field, or noncanonical Base64.
 * Call only after request/project admission; storage still must decode and validate. */
export function parseAiImageInput(value:unknown):readonly ImageInput[]|null{
 try{
  const root=exact(value,['imageProtocol','images']);
  if(!root||root.imageProtocol!==AI_IMAGE_INPUT_PROTOCOL||!Array.isArray(root.images)||root.images.length<1||root.images.length>AI_IMAGE_INPUT_MAX_COUNT)return null;
  const result:ImageInput[]=[];let total=0;
  for(const raw of root.images){
   const row=exact(raw,['mimeType','base64']);
   if(!row||!isAiImageMime(row.mimeType)||typeof row.base64!=='string')return null;
   const text=row.base64,n=text.length;
   if(!n||n%4||n>4*Math.ceil(AI_IMAGE_INPUT_MAX_BYTES/3))return null;
   const pad=text.endsWith('==')?2:text.endsWith('=')?1:0;
   const decodedLength=n/4*3-pad;
   if(decodedLength<1||decodedLength>AI_IMAGE_INPUT_MAX_BYTES||total+decodedLength>AI_IMAGE_INPUT_TOTAL_BYTES)return null;
   // Check alphabet without a deeply repeated regex or large temporary string.
   for(let i=0;i<n-pad;i++){const c=text.charCodeAt(i);if(!(c>=65&&c<=90||c>=97&&c<=122||c>=48&&c<=57||c===43||c===47))return null;}
   const data=Buffer.from(text,'base64');
   if(data.length!==decodedLength||data.toString('base64')!==text)return null;
   total+=data.length;result.push({mimeType:row.mimeType,data});
  }
  const prepared=prepareImages(result);
  return prepared?Object.freeze(prepared.map(x=>Object.freeze({mimeType:x.reference.mimeType,data:x.data}))):null;
 }catch{return null;}
}
