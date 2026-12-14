import {imageMimeOf} from '../../packages/contracts/raster-mime.ts';
export interface ImageDimensions{readonly width:number;readonly height:number}
const size=(width:number,height:number):ImageDimensions|null=>width>0&&height>0?{width,height}:null;
/** Preflight only: static image header dimensions, not full decoder validation.
 * Animated containers are rejected for this bounded multi-view path. */
export function rasterDimensions(path:string,bytes:Uint8Array):ImageDimensions|null{
 const mime=imageMimeOf(path,bytes);if(!mime)return null;
 const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const tag=(o:number,n:number)=>String.fromCharCode(...bytes.subarray(o,o+n));
 if(mime==='image/png'){
  if(bytes.length<33||d.getUint32(8)!==13||tag(12,4)!=='IHDR')return null;
  const result=size(d.getUint32(16),d.getUint32(20));let data=false;
  for(let o=8;o+12<=bytes.length;){
   const length=d.getUint32(o),type=tag(o+4,4),end=o+12+length;
   if(end>bytes.length||type==='acTL'||type==='fcTL'||type==='fdAT'||(type==='IHDR'&&o!==8))return null;
   if(type==='IDAT')data=true;
   if(type==='IEND')return data&&length===0&&end===bytes.length?result:null;
   o=end;
  }
  return null;
 }
 if(mime==='image/jpeg'){
  let result:ImageDimensions|null=null;
  for(let o=2;o<bytes.length;){
   if(bytes[o++]!==255)return null;
   while(o<bytes.length&&bytes[o]===255)o++;
   const marker=bytes[o++];
   if(marker===0xda){
    if(o+2>bytes.length)return null;
    const length=d.getUint16(o);return length>=6&&o+length<=bytes.length?result:null;
   }
   if(marker===0xd9||marker===0||marker===0xd8||marker===undefined||o+2>bytes.length)return null;
   const length=d.getUint16(o);if(length<2||o+length>bytes.length)return null;
   // Only ordinary baseline, extended sequential and progressive JPEG.
   if([0xc0,0xc1,0xc2].includes(marker)){
    if(result||length<8||bytes[o+2]!==8)return null;
    result=size(d.getUint16(o+5),d.getUint16(o+3));if(!result)return null;
   }else if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))return null;
   o+=length;
  }
  return null;
 }
 if(bytes.length<20||d.getUint32(4,true)+8!==bytes.length)return null;
 let canvas:ImageDimensions|null=null,frame:ImageDimensions|null=null;
 const u24=(o:number)=>bytes[o]+256*bytes[o+1]+65536*bytes[o+2];
 for(let o=12;o+8<=bytes.length;){
  const type=tag(o,4),length=d.getUint32(o+4,true),p=o+8,end=p+length+(length%2);
  if(end>bytes.length||type==='ANIM'||type==='ANMF')return null;
  if(type==='VP8X'){
   if(canvas||o!==12||length!==10||(bytes[p]&2)!==0)return null;
   canvas=size(u24(p+4)+1,u24(p+7)+1);
  }else if(type==='VP8 '){
   if(frame||length<10||(bytes[p]&1)!==0||bytes[p+3]!==157||bytes[p+4]!==1||bytes[p+5]!==42)return null;
   frame=size(d.getUint16(p+6,true)&0x3fff,d.getUint16(p+8,true)&0x3fff);if(!frame)return null;
  }else if(type==='VP8L'){
   if(frame||length<5||bytes[p]!==47)return null;
   const bits=d.getUint32(p+1,true);if(bits>>>29)return null;
   frame=size((bits&0x3fff)+1,((bits>>>14)&0x3fff)+1);
  }
  o=end;
  if(o===bytes.length)return frame&&(!canvas||canvas.width===frame.width&&canvas.height===frame.height)?frame:null;
 }
 return null;
}
