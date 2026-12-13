import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pngFixture} from './helpers/ai-image-fixture.mjs';
import {parseAiImageInput} from '../../apps/server/src/ai-image-input.ts';
import {AI_IMAGE_INPUT_BODY_BYTES,AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,AI_IMAGE_INPUT_MAX_COUNT} from '../../packages/contracts/ai-image-input.ts';
import {IMAGE_MAX_BYTES,IMAGE_TURN_MAX_BYTES,IMAGE_TURN_MAX_COUNT} from '../../packages/storage/ai-image-attachment.ts';
const image=pngFixture(2,2);
const part={mimeType:'image/png',base64:image.toString('base64')};
const payload=(images=[part])=>({imageProtocol:1,images});
test('D01 bounded image wire constants match storage and valid inputs preserve bytes/order',()=>{
 assert.deepEqual([AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,AI_IMAGE_INPUT_MAX_COUNT],[IMAGE_MAX_BYTES,IMAGE_TURN_MAX_BYTES,IMAGE_TURN_MAX_COUNT]);
 const second=pngFixture(3,2);
 const result=parseAiImageInput(payload([part,{mimeType:'image/png',base64:second.toString('base64')}]));
 assert.deepEqual(result.map(x=>Buffer.from(x.data)),[image,second]);
 assert.ok(AI_IMAGE_INPUT_BODY_BYTES>4*Math.ceil(IMAGE_TURN_MAX_BYTES/3));
 assert.ok(AI_IMAGE_INPUT_BODY_BYTES<15*1024*1024);
});
test('D02 reject legacy/forged protocol, extras, malformed or noncanonical Base64 and MIME mismatch',()=>{
 for(const value of [null,{},payload([]),payload(Array(5).fill(part)),{...payload(),imageProtocol:2},{...payload(),supportsImages:true},payload([{...part,path:'C:/private.png'}]),payload([{...part,url:'https://example.com/image.png'}]),payload([{...part,mimeType:'image/jpeg'}]),payload([{...part,mimeType:'image/svg+xml'}]),...['','Zg','Zg==\n','Zg==A','Zh==','data:image/png;base64,'+part.base64,'https://example.com/p.png','____'].map(base64=>payload([{...part,base64}]))])assert.equal(parseAiImageInput(value),null);
});
test('D03 preflight rejects single and total decoded byte budgets, including canonical Base64',()=>{
 const large=Buffer.alloc(IMAGE_MAX_BYTES+1).toString('base64');
 assert.equal(parseAiImageInput(payload([{...part,base64:large}])),null);
 const max=Buffer.alloc(IMAGE_MAX_BYTES);image.copy(max);
 const p={...part,base64:max.toString('base64')};
 assert.equal(parseAiImageInput(payload([p,p,part])),null);
 // Wire parser is not full decoder; signature-bearing bytes still require storage admission.
 assert.equal(parseAiImageInput(payload([p,p])).length,2);
});
