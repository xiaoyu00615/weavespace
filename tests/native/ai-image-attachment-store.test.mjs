import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deflateSync} from 'node:zlib';
import {validatePngPixelStream} from '../../packages/storage/ai-png-pixel-stream.ts';
import {pngFixture,pngChunk} from './helpers/ai-image-fixture.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {appendStoredImageTurn,appendStoredSession,appendStoredTurnMessage,readStoredSession,readStoredTurns,readStoredTurnImages} from '../../packages/storage/ai-session-store.ts';
import {IMAGE_CHUNK_BYTES,prepareImages,chunkName} from '../../packages/storage/ai-image-attachment.ts';
import {createProjectChatRuntime} from '../../packages/ai/project-chat-runtime.ts';
const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(){
 const files=new Map(),calls=[];let allowed=true;
 const port={
  validateImage(_mime,_bytes){return {status:'ready',width:1,height:1};}, // explicit trusted fake; real decoder is separately tested on Windows
  readFile(parent,name,max){calls.push(['read',name]);const b=files.get(name);if(!b)throw Object.assign(Error('missing'),{code:'ENOENT'});if(b.length>max)throw Object.assign(Error('large'),{code:'ERR_SIZE_LIMIT'});return Buffer.from(b);},
  createFile(parent,name,data){assert.ok(data.length<=400*1024);calls.push(['stage',name]);const stage={name,data:Buffer.from(data)};files.set(name,stage.data);return stage;},
  publishNoReplace(parent,stage,name){calls.push(['publish',name]);if(files.has(name))throw Object.assign(Error('exists'),{code:'EEXIST'});files.set(name,stage.data);files.delete(stage.name);return true;},
  discardStagedFile(stage){files.delete(stage.name);return true;},close(){return true;}
 };
 return {files,calls,context:{port,parent:{},scope:{projectDataId:randomUUID(),sessionId:randomUUID()},authorized:()=>allowed},deny(){allowed=false;}};
}
// Exact-length PNG containers for chunk boundary tests, padded with a private ancillary chunk.
function png(size=IMAGE_CHUNK_BYTES+37,fill=0x53){const base=pngFixture(1,1,fill);if(size<base.length+12)return base;return Buffer.concat([base.subarray(0,-12),pngChunk('vpAg',Buffer.alloc(size-base.length-12,fill)),base.subarray(-12)]);}
function request(content='',expectedHead=null){return {mutationId:randomUUID(),expectedHead,message:{role:'user',content}};}
function metadata(q){return {turnId:randomUUID(),role:'user',displayName:'Tester',model:{profileId:'vision',label:'Vision',wireModel:'vision'},at:'2026-12-13T00:00:00.000Z',chars:Array.from(q.message.content).length};}
const input=b=>[{mimeType:'image/png',data:b}];
test('IC01 V1 text bytes preserved; image-only V2 commit anchors ordered descriptors and chunks',()=>{
 const f=fixture(),c=f.context,q=request('old'),old=appendStoredSession(c,q);
 assert.equal(old.status,'committed');
 const raw=f.files.get('commit-000001.json');
 assert.equal(JSON.parse(raw).version,1);
 assert.equal(hash(raw),old.digest);
 const image=png(),next=request('',old.digest),m=metadata(next);
 const r=appendStoredImageTurn(c,next,m,input(image));assert.equal(r.status,'committed');
 assert.equal(JSON.parse(f.files.get('commit-000002.json')).version,2);
 assert.deepEqual(f.files.get('commit-000001.json'),raw);
 const expected={digest:hash(image),mimeType:'image/png',bytes:image.length};
 assert.deepEqual(readStoredSession(c).messages,[q.message,{role:'user',content:'',images:[expected]}]);
 const turns=readStoredTurns(c);assert.equal(turns.status,'ready');assert.deepEqual(turns.turns[1].user.commit.message.images,[expected]);
 const reopened={...c,parent:{}};const images=readStoredTurnImages(reopened,2);
 assert.equal(images.status,'ready');assert.deepEqual(images.images,[{reference:expected,data:image}]);
 assert.equal(f.files.get(chunkName(expected,0)).length,IMAGE_CHUNK_BYTES);
 assert.equal(f.files.get(chunkName(expected,1)).length,37);
 assert.deepEqual(readStoredTurnImages(c,1),{status:'ready',images:[]});
 assert.ok(f.calls.findIndex(x=>x[0]==='publish'&&x[1].startsWith('image-'))<f.calls.findIndex(x=>x[0]==='publish'&&x[1]==='commit-000002.json'));
 assert.equal(appendStoredImageTurn(c,next,m,input(image)).status,'duplicate');
 assert.equal(appendStoredImageTurn(c,next,m,input(png(image.length,0x54))).status,'conflict');
});
test('IC02 missing, truncated or altered chunks never return partial data',()=>{
 const f=fixture(),c=f.context,q=request('two'),m=metadata(q),a=png(),b=pngFixture(1,1,99);
 assert.equal(appendStoredImageTurn(c,q,m,[...input(a),...input(b)]).status,'committed');
 const ref=prepareImages(input(b))[0].reference,name=chunkName(ref,0);
 f.files.delete(name);
 assert.deepEqual(readStoredTurnImages(c,1),{status:'missing'});
 assert.equal(readStoredSession(c).messages[0].images.length,2);
 assert.equal(appendStoredImageTurn(c,q,m,[...input(a),...input(b)]).status,'conflict');
 f.files.set(name,Buffer.alloc(b.length,7));
 assert.deepEqual(readStoredTurnImages(c,1),{status:'conflict'});
 f.files.set(name,b.subarray(0,10));
 assert.deepEqual(readStoredTurnImages(c,1),{status:'conflict'});
});
test('IC03 foreign scope, uncommitted blobs and descriptor-only legacy writes cannot expose images',()=>{
 const f=fixture(),c=f.context,q=request('one'),m=metadata(q),b=png(),ref=prepareImages(input(b))[0].reference;
 assert.equal(appendStoredSession(c,{...q,message:{...q.message,images:[ref]}}).status,'invalid');
 assert.equal(appendStoredTurnMessage(c,{...q,message:{...q.message,images:[ref]}},m).status,'invalid');
 f.files.set(chunkName(ref,0),b.subarray(0,IMAGE_CHUNK_BYTES));
 assert.equal(readStoredTurnImages(c,1).status,'invalid');
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'committed');
 assert.equal(readStoredTurnImages({...c,scope:{...c.scope,sessionId:randomUUID()}},1).status,'conflict');
 assert.equal(readStoredTurnImages({...c,scope:{...c.scope,projectDataId:randomUUID()}},1).status,'conflict');
});
test('IC04 revoked read after a chunk cannot leak any bytes; denied calls have no native effects',()=>{
 const f=fixture(),c=f.context,q=request('one'),m=metadata(q);
 assert.equal(appendStoredImageTurn(c,q,m,input(png())).status,'committed');
 const port={...c.port,readFile(...a){const b=c.port.readFile(...a);if(a[1].startsWith('image-'))f.deny();return b;}};
 assert.deepEqual(readStoredTurnImages({...c,port},1),{status:'unavailable'});
 const n=f.calls.length;assert.equal(appendStoredImageTurn(c,q,m,input(png())).status,'unavailable');assert.equal(readStoredTurnImages(c,1).status,'unavailable');assert.equal(f.calls.length,n);
});
test('IC05 interrupted publication keeps orphan unreferenced, exact retry cannot overwrite',()=>{
 const f=fixture(),c=f.context,q=request('one'),m=metadata(q),b=png();
 const port={...c.port,publishNoReplace(...args){const r=c.port.publishNoReplace(...args);if(args[2].startsWith('image-'))throw Error('lost receipt');return r;},discardStagedFile(){assert.fail('attempted publication cannot discard');}};
 assert.equal(appendStoredImageTurn({...c,port},q,m,input(b)).status,'unknown');
 assert.equal(readStoredSession(c).revision,0);
 assert.equal(readStoredTurnImages(c,1).status,'invalid');
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'committed');
 assert.deepEqual(readStoredTurnImages(c,1).images[0].data,b);
});
test('IC06 limits, invalid MIME and assistant role rejected before publication',()=>{
 const f=fixture(),c=f.context,q=request('one'),m=metadata(q),b=png(24);
 for(const imgs of [[],Array.from({length:5},()=>input(b)[0]),[{mimeType:'image/svg+xml',data:b}],input(Buffer.alloc(24)),input(png(5*1024*1024+1)),[...input(png(4*1024*1024)),...input(png(4*1024*1024)),...input(png(4*1024*1024))]]){
  assert.equal(appendStoredImageTurn(c,q,m,imgs).status,'invalid');
 }
 assert.equal(appendStoredImageTurn(c,{...q,message:{role:'assistant',content:'one'}},m,input(b)).status,'invalid');
 assert.equal(f.files.size,0);
});
test('IC07 current text-only runtime cannot silently omit historical images',async()=>{
 const f=fixture(),c=f.context,q=request('one'),m=metadata(q);
 assert.equal(appendStoredImageTurn(c,q,m,input(png())).status,'committed');
 const chat=createProjectChatRuntime({actorId:'host',sessions:{async read(){return readStoredSession(c);},async append(){assert.fail('no append');}},models:{async run(){assert.fail('no network');},cancel(){return false;}}});
 const ref={projectId:'p',...c.scope};
 assert.deepEqual(await chat.send(ref,'model','follow up',()=>{}),{status:'failed',stage:'read',code:'image-context-unavailable'});
});

test('IC08 missing decoder, rejected decode and aggregate pixels cause no publication; read refuses unavailable decoder',()=>{
 const f=fixture(),c=f.context,q=request('test'),m=metadata(q),b=pngFixture(1,1);
 for(const [decoder,status] of [[undefined,'unavailable'],[()=>({status:'invalid'}),'invalid'],[()=>({status:'ready',width:9000,height:1}),'invalid']]){
  assert.equal(appendStoredImageTurn({...c,port:{...c.port,validateImage:decoder}},q,m,input(b)).status,status);
  assert.equal(f.files.size,0);
 }
 const big=()=>({status:'ready',width:4096,height:4096});
 assert.equal(appendStoredImageTurn({...c,port:{...c.port,validateImage:big}},q,m,[...input(b),...input(b),...input(b)]).status,'invalid');
 assert.equal(f.files.size,0);
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'committed');
 assert.deepEqual(readStoredTurnImages({...c,port:{...c.port,validateImage:undefined}},1),{status:'unavailable'});
 assert.deepEqual(readStoredTurnImages({...c,port:{...c.port,validateImage:()=>({status:'invalid'})}},1),{status:'conflict'});
});

test('IC09 unsuccessful image writes are conservatively charged, retry receives new reservation, exact committed retry does not',()=>{
 const f=fixture(),c=f.context,q=request('retry'),m=metadata(q),b=pngFixture(1,1);
 const port={...c.port,publishNoReplace(...args){if(args[2].startsWith('image-'))throw Error('uncertain');return c.port.publishNoReplace(...args);}};
 assert.equal(appendStoredImageTurn({...c,port},q,m,input(b)).status,'unknown');
 assert.equal(readStoredSession(c).revision,0);
 assert.ok(f.files.has('attachment-budget-001.json'));
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'committed');
 assert.ok(f.files.has('attachment-budget-002.json'));
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'duplicate');
 assert.equal(f.files.has('attachment-budget-003.json'),false);
});
test('IC10 exhausted or corrupt reservation journal prevents chunk publication',()=>{
 const f=fixture(),c=f.context,q=request('budget'),m=metadata(q),b=pngFixture(1,1);
 for(let i=1;i<=26;i++)f.files.set('attachment-budget-'+String(i).padStart(3,'0')+'.json',Buffer.from(JSON.stringify({version:1,...c.scope,slot:i,digest:'a'.repeat(64),bytes:10*1024*1024})));
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'invalid');
 assert.equal([...f.files.keys()].some(n=>n.startsWith('image-')),false);
 f.files.delete('attachment-budget-001.json');
 assert.equal(appendStoredImageTurn(c,q,m,input(b)).status,'conflict');
 assert.equal(readStoredSession(c).revision,0);
});

test('IC11 PNG raster admission independently rejects malformed compression, wrong lengths, filters and trailing compressed bytes',()=>{
 const raw=pngFixture(1,1),header=raw.subarray(0,33),end=raw.subarray(-12);
 const replace=(compressed)=>Buffer.concat([header,pngChunk('IDAT',compressed),end]);
 const legal=deflateSync(Buffer.from([0,12,34,56]));
 assert.equal(validatePngPixelStream(raw),true);
 assert.equal(validatePngPixelStream(replace(legal)),true);
 for(const bad of [Buffer.from([0,1,2,3,4]),deflateSync(Buffer.from([0,1,2])),deflateSync(Buffer.from([0,1,2,3,4])),deflateSync(Buffer.from([5,1,2,3])),Buffer.concat([legal,Buffer.from([0,1])]),legal.subarray(0,-1)]){
  const data=replace(bad);assert.equal(validatePngPixelStream(data),false);
  const f=fixture(),q=request('malformed'),m=metadata(q);
  let called=false;const port={...f.context.port,validateImage(){called=true;return {status:'ready',width:1,height:1};}};
  assert.equal(appendStoredImageTurn({...f.context,port},q,m,input(data)).status,'invalid');
  assert.equal(called,false);
  assert.equal(f.files.size,0);
 }
});
test('IC12 valid Adam7 stream and palette PNG admission, invalid color-depth combinations rejected',()=>{
 const signature=Buffer.from([137,80,78,71,13,10,26,10]);
 const header=(w,h,depth,color,interlace)=>{const b=Buffer.alloc(13);b.writeUInt32BE(w);b.writeUInt32BE(h,4);b[8]=depth;b[9]=color;b[12]=interlace;return pngChunk('IHDR',b);};
 const end=pngChunk('IEND',Buffer.alloc(0));
 // 3x3 Adam7 grayscale 8-bit: passes 1,4,5,6,7 contribute one, one, two, two, three pixels.
 const adam=Buffer.from([0,1,0,2,0,3,4,0,5,0,6,0,7,8,9]);
 const image=(head,pixels,extra=[])=>Buffer.concat([signature,head,...extra,pngChunk('IDAT',deflateSync(pixels)),end]);
 assert.equal(validatePngPixelStream(image(header(3,3,8,0,1),adam)),true);
 assert.equal(validatePngPixelStream(image(header(3,3,8,0,1),adam.subarray(0,-1))),false);
 const indexed=header(1,1,1,3,0),palette=pngChunk('PLTE',Buffer.from([0,0,0,255,255,255]));
 assert.equal(validatePngPixelStream(image(indexed,Buffer.from([0,0]),[palette])),true);
 assert.equal(validatePngPixelStream(image(indexed,Buffer.from([0,0]))),false);
 assert.equal(validatePngPixelStream(image(header(1,1,4,2,0),Buffer.from([0,0,0]))),false);
});
