// Deterministic native-only raster fixtures. Called only inside the owned CI directory.
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {deflateSync} from 'node:zlib';
function crc32(bytes){
 let c=0xffffffff;
 for(const byte of bytes){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}
 return (c^0xffffffff)>>>0;
}
function chunk(name,data){
 const body=Buffer.concat([Buffer.from(name),data]),length=Buffer.alloc(4),crc=Buffer.alloc(4);
 length.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(body));return Buffer.concat([length,body,crc]);
}
function png(w,h){
 const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=0;
 const raster=Buffer.alloc((w+1)*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)raster[y*(w+1)+x+1]=(Math.floor(x/40)+Math.floor(y/40))%2?180:80;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raster)),chunk('IEND',Buffer.alloc(0))]);
}
const directory=process.argv[2];if(!directory)throw Error('Owned fixture directory required');
writeFileSync(join(directory,'compare-wide.png'),png(1600,1200),{flag:'wx'});
writeFileSync(join(directory,'compare-large.png'),png(2400,1600),{flag:'wx'});
