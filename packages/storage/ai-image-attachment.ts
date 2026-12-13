/** Host-internal bounded image descriptors; no filesystem or network authority. */
import {createHash} from 'node:crypto';
import {validatePngPixelStream} from './ai-png-pixel-stream.ts';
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

/** Structural admission before invoking a platform decoder. Bounded by input size.
 * Original bytes are preserved; this is not metadata stripping or sanitization. */
export const IMAGE_MAX_EDGE=8192, IMAGE_MAX_PIXELS=16*1024*1024, IMAGE_TURN_MAX_PIXELS=32*1024*1024;
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc(b:Buffer,start:number,end:number):number{let c=0xffffffff;for(let i=start;i<end;i++)c=crcTable[(c^b[i])&255]^(c>>>8);return (c^0xffffffff)>>>0;}
export function imageContainerValid(type:ImageMime,b:Buffer):boolean{
 if(b.length>IMAGE_MAX_BYTES||!matchesImageSignature(type,b))return false;
 if(type==='image/png'){
  let pos=8,idat=false,ihdr=false;
  while(pos+12<=b.length){
   const len=b.readUInt32BE(pos),end=pos+12+len;if(end>b.length)return false;
   const name=b.toString('latin1',pos+4,pos+8);
   if(!/^[A-Za-z]{4}$/.test(name)||crc(b,pos+4,end-4)!==b.readUInt32BE(end-4))return false;
   if(!ihdr){if(name!=='IHDR'||len!==13)return false;ihdr=true;const w=b.readUInt32BE(pos+8),h=b.readUInt32BE(pos+12);if(!w||!h||w>IMAGE_MAX_EDGE||h>IMAGE_MAX_EDGE||w*h>IMAGE_MAX_PIXELS)return false;}
   else if(name==='IHDR')return false;
   if(name==='acTL'||name==='fcTL'||name==='fdAT')return false;
   if(name==='IDAT')idat=true;
   if(name==='IEND')return len===0&&idat&&end===b.length;
   pos=end;
  }
  return false;
 }
 if(type==='image/jpeg')return b[b.length-2]===255&&b[b.length-1]===217;
 if(b.readUInt32LE(4)!==b.length-8)return false;
 let pos=12,frames=0;
 while(pos+8<=b.length){
  const kind=b.toString('latin1',pos,pos+4),len=b.readUInt32LE(pos+4),end=pos+8+len+(len%2);
  if(end>b.length||kind==='ANIM'||kind==='ANMF')return false;
  if(kind==='VP8X'&&(len!==10||(b[pos+8]&2)!==0))return false;
  if(kind==='VP8 '||kind==='VP8L')frames++;
  pos=end;
 }
 return pos===b.length&&frames===1;
}
export type ImageDecodeResult={readonly status:'ready';readonly width:number;readonly height:number}|{readonly status:'invalid'|'limit'|'unavailable'};
export type ImageDecoder=(mime:ImageMime,bytes:Buffer)=>ImageDecodeResult;
export function validateDecodedImages(images:readonly PreparedImage[],decoder:ImageDecoder|undefined):'ready'|'invalid'|'unavailable'{
 if(!decoder)return 'unavailable';
 let pixels=0;
 try{
  for(const image of images){
   if(!imageContainerValid(image.reference.mimeType,image.data))return 'invalid';
   if(image.reference.mimeType==='image/png'&&!validatePngPixelStream(image.data))return 'invalid';
   const r=decoder(image.reference.mimeType,Buffer.from(image.data));
   if(r?.status==='unavailable')return 'unavailable';
   if(r?.status!=='ready'||!Number.isSafeInteger(r.width)||!Number.isSafeInteger(r.height)||r.width<1||r.height<1||r.width>IMAGE_MAX_EDGE||r.height>IMAGE_MAX_EDGE||r.width*r.height>IMAGE_MAX_PIXELS)return 'invalid';
   pixels+=r.width*r.height;if(pixels>IMAGE_TURN_MAX_PIXELS)return 'invalid';
  }
  return 'ready';
 }catch{return 'unavailable';}
}
