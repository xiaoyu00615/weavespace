/** Host-internal bounded image descriptors; no filesystem or network authority. */
import {createHash} from 'node:crypto';
export const IMAGE_MAX_BYTES=5*1024*1024, IMAGE_TURN_MAX_BYTES=10*1024*1024, IMAGE_TURN_MAX_COUNT=4;
export const IMAGE_CHUNK_BYTES=256*1024, IMAGE_SESSION_MAX_BYTES=256*1024*1024;
export type ImageMime='image/png'|'image/jpeg'|'image/webp';
export interface ImageReference {readonly digest:string;readonly mimeType:ImageMime;readonly bytes:number}
export interface ImageInput {readonly mimeType:ImageMime;readonly data:Uint8Array}
export interface PreparedImage {readonly reference:ImageReference;readonly data:Buffer}
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const mime=(v:unknown):v is ImageMime=>v==='image/png'||v==='image/jpeg'||v==='image/webp';
function fields(v:unknown,keys:readonly string[]):Record<string,unknown>|null{
 if(!v||typeof v!=='object'||Array.isArray(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v))||Reflect.ownKeys(v).length!==keys.length)return null;
 const r:Record<string,unknown>=Object.create(null);
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!d.enumerable||!('value' in d))return null;r[k]=d.value;}
 return r;
}
export function parseImageReferences(v:unknown):readonly ImageReference[]|null{
 try{
  if(!Array.isArray(v)||!v.length||v.length>IMAGE_TURN_MAX_COUNT)return null;
  const result:ImageReference[]=[];let total=0;
  for(const item of v){
   const r=fields(item,['digest','mimeType','bytes']);
   if(!r||!digest(r.digest)||!mime(r.mimeType)||typeof r.bytes!=='number'||!Number.isSafeInteger(r.bytes)||r.bytes<1||r.bytes>IMAGE_MAX_BYTES)return null;
   total+=r.bytes;if(total>IMAGE_TURN_MAX_BYTES)return null;
   result.push(Object.freeze({digest:r.digest,mimeType:r.mimeType,bytes:r.bytes}));
  }
  return Object.freeze(result);
 }catch{return null;}
}
export const imageDigest=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
export function matchesImageSignature(type:ImageMime,b:Buffer):boolean{
 if(type==='image/png')return b.length>=24&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&b.toString('ascii',12,16)==='IHDR';
 if(type==='image/jpeg')return b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255;
 return b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP';
}
/** C1 storage preparation. Full decoder admission is a separate C2 gate before renderer exposure. */
export function prepareImages(v:unknown):readonly PreparedImage[]|null{
 try{
  if(!Array.isArray(v)||!v.length||v.length>IMAGE_TURN_MAX_COUNT)return null;
  const result:PreparedImage[]=[];let total=0;
  for(const item of v){
   const r=fields(item,['mimeType','data']);
   if(!r||!mime(r.mimeType)||!(r.data instanceof Uint8Array)||r.data.byteLength<1||r.data.byteLength>IMAGE_MAX_BYTES)return null;
   total+=r.data.byteLength;if(total>IMAGE_TURN_MAX_BYTES)return null;
   const data=Buffer.from(r.data);
   if(!matchesImageSignature(r.mimeType,data))return null;
   result.push(Object.freeze({reference:Object.freeze({digest:imageDigest(data),mimeType:r.mimeType,bytes:data.length}),data}));
  }
  return Object.freeze(result);
 }catch{return null;}
}
export function chunkName(ref:ImageReference,index:number):string{
 if(!digest(ref.digest)||!Number.isSafeInteger(index)||index<0||index>=Math.ceil(ref.bytes/IMAGE_CHUNK_BYTES))throw Error('invalid chunk');
 return 'image-'+ref.digest+'-'+String(index).padStart(3,'0')+'.bin';
}
