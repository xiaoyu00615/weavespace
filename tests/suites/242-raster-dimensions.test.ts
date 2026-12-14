import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rasterDimensions} from '../../plugins/image-viewer/raster-dimensions.ts';
const png=(w:number,h:number,animated=false)=>{
 const chunks:Buffer[]=[Buffer.from([137,80,78,71,13,10,26,10])];
 const chunk=(tag:string,data:Buffer)=>{const len=Buffer.alloc(4);len.writeUInt32BE(data.length);chunks.push(len,Buffer.from(tag),data,Buffer.alloc(4));};
 const head=Buffer.alloc(13);head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;
 chunk('IHDR',head);if(animated)chunk('acTL',Buffer.alloc(8));chunk('IDAT',Buffer.from([1]));chunk('IEND',Buffer.alloc(0));return Buffer.concat(chunks);
};
const jpeg=(w:number,h:number)=>Buffer.from([255,216,255,192,0,11,8,h>>8,h&255,w>>8,w&255,1,1,17,0,255,218,0,8,1,1,0,0,63,0,255,217]);
const webp=(w:number,h:number,animated=false)=>{
 const p=Buffer.alloc(10);p[3]=157;p[4]=1;p[5]=42;p.writeUInt16LE(w,6);p.writeUInt16LE(h,8);
 const chunks=animated?[Buffer.from('ANIM'),Buffer.from([0,0,0,0])]:[Buffer.from('VP8 '),Buffer.from([10,0,0,0]),p];
 const body=Buffer.concat([Buffer.from('WEBP'),...chunks]);const len=Buffer.alloc(4);len.writeUInt32LE(body.length);
 return Buffer.concat([Buffer.from('RIFF'),len,body]);
};
test('IMG02-P01 PNG header preflight validates chunk boundaries and refuses animation',()=>{
 assert.deepEqual(rasterDimensions('a.png',png(4096,2160)),{width:4096,height:2160});
 assert.equal(rasterDimensions('a.png',png(0,2)),null);assert.equal(rasterDimensions('a.png',png(2,2,true)),null);
 assert.equal(rasterDimensions('a.png',png(2,2).subarray(0,-1)),null);
});
test('IMG02-P02 JPEG SOF dimensions and truncated header',()=>{
 assert.deepEqual(rasterDimensions('a.jpg',jpeg(1920,1080)),{width:1920,height:1080});
 assert.equal(rasterDimensions('a.jpg',jpeg(0,2)),null);assert.equal(rasterDimensions('a.jpg',jpeg(2,2).subarray(0,12)),null);
});
test('IMG02-P03 WebP static frame dimensions, signature mismatch and animation denied',()=>{
 assert.deepEqual(rasterDimensions('a.webp',webp(320,240)),{width:320,height:240});
 assert.equal(rasterDimensions('a.webp',webp(320,240,true)),null);
 assert.equal(rasterDimensions('a.webp',webp(320,240).subarray(0,-1)),null);
 assert.equal(rasterDimensions('a.png',webp(320,240)),null);
 const bits=Buffer.alloc(5);bits[0]=47;bits.writeUInt32LE(3|(4<<14),1);
 const b=Buffer.concat([Buffer.from('RIFF'),Buffer.from([18,0,0,0]),Buffer.from('WEBPVP8L'),Buffer.from([5,0,0,0]),bits,Buffer.alloc(1)]);
 assert.deepEqual(rasterDimensions('a.webp',b),{width:4,height:5});
});
