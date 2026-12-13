import {deflateSync} from 'node:zlib';
const table=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc(b){let c=0xffffffff;for(const x of b)c=table[(c^x)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
export function pngChunk(name,data){const n=Buffer.from(name),b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);n.copy(b,4);data.copy(b,8);b.writeUInt32BE(crc(b.subarray(4,b.length-4)),b.length-4);return b;}
export function pngFixture(w=400,h=420,fill=0x53){
 const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
 const scan=Buffer.alloc((w*3+1)*h,fill);for(let i=0;i<h;i++)scan[i*(w*3+1)]=0;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(scan,{level:0})),pngChunk('IEND',Buffer.alloc(0))]);
}
