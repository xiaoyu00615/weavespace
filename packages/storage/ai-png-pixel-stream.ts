/** Strict bounded PNG raster-stream validation before a permissive platform codec.
 * Called after container, chunk CRC, dimension and animation checks.
 * Supports all legal color/depth combinations and Adam7 passes.
 */
import {inflateSync} from 'node:zlib';
const MAX_RASTER_BYTES=64*1024*1024;
const PASSES=[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] as const;
export function validatePngPixelStream(b:Buffer):boolean{
 try{
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20),depth=b[24],color=b[25],interlace=b[28];
  if(!w||!h||w>8192||h>8192||w*h>16*1024*1024||b[26]!==0||b[27]!==0||(interlace!==0&&interlace!==1))return false;
  const channels=color===0?1:color===2?3:color===3?1:color===4?2:color===6?4:0;
  const allowed=color===0?[1,2,4,8,16]:color===3?[1,2,4,8]:[8,16];
  if(!channels||!allowed.includes(depth))return false;
  const rows:{stride:number;count:number}[]=[];
  let expected=0;
  for(const [x,y,dx,dy] of interlace===1?PASSES:[[0,0,1,1] as const]){
   const pw=Math.max(0,Math.ceil((w-x)/dx)),ph=Math.max(0,Math.ceil((h-y)/dy));
   if(!pw||!ph)continue;
   const stride=1+Math.ceil(pw*channels*depth/8);
   expected+=stride*ph;
   if(expected>MAX_RASTER_BYTES)return false;
   rows.push({stride,count:ph});
  }
  const chunks:Buffer[]=[];let pos=8,started=false,ended=false,palette=false;
  while(pos+12<=b.length){
   const len=b.readUInt32BE(pos),end=pos+12+len;
   if(end>b.length)return false;
   const kind=b.toString('latin1',pos+4,pos+8);
   if(kind==='PLTE'){
    if(palette||started||color===0||color===4||!len||len%3!==0||len>768||(color===3&&len/3>2**depth))return false;
    palette=true;
   }
   if(kind==='IDAT'){
    if(ended)return false;
    started=true;chunks.push(b.subarray(pos+8,end-4));
   }else if(started)ended=true;
   pos=end;
  }
  if(!started||(color===3&&!palette))return false;
  const compressed=Buffer.concat(chunks);
  if(!compressed.length||!expected)return false;
  // Node's type declaration does not model the info:true return shape.
  const decoded:unknown=inflateSync(compressed,{maxOutputLength:expected,info:true});
  if(!decoded||typeof decoded!=='object'||!('buffer' in decoded)||!Buffer.isBuffer(decoded.buffer)||!('engine' in decoded)||!decoded.engine||typeof decoded.engine!=='object'||!('bytesWritten' in decoded.engine))return false;
  const raster=decoded.buffer;
  if(raster.length!==expected||decoded.engine.bytesWritten!==compressed.length)return false;
  let offset=0;
  for(const {stride,count} of rows)for(let i=0;i<count;i++,offset+=stride)if(raster[offset]>4)return false;
  return offset===expected;
 }catch{return false;}
}
