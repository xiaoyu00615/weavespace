import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pngFixture,pngChunk} from './helpers/ai-image-fixture.mjs';
import {prepareImages,validateDecodedImages,imageContainerValid} from '../../packages/storage/ai-image-attachment.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const validate=native.validateImage;
// 3x2 RGB raster encoded by Pillow and independently decoded before commit.
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCt4p02wHia+UWVsArhQBEvACgAdKKKK/TMn/5F2H/wQ/8ASUe/hf4EPRfkf//Z','base64');
const webp=Buffer.from('UklGRmQAAABXRUJQVlA4IFgAAADwAgCdASoDAAIAAUAmJagCdLoBQAKoAyQD9AAW7PazAADif/x223wt/87x3gqVDYDzZP/sxvj6yv4U3/5Nl/0xvj6yv4U3/loX3gaxymehwaRA5TOSQAAA','base64');
test('ID01 actual Windows PNG and JPEG pixel decoding; MIME mismatch rejected',()=>{
 const data=pngFixture(400,420);
 assert.deepEqual(validate('image/png',data),{status:'ready',width:400,height:420});
 assert.equal(createHash('sha256').update(jpeg).digest('hex'),'b53b24b6bb1bfed0ba57d5bb8a659f4115aef46e7ab5b9821fad8dae181844d1');
 const jpegResult=validate('image/jpeg',jpeg);
 console.log('ID01 JPEG_NATIVE_RESULT',JSON.stringify(jpegResult));
 assert.deepEqual(jpegResult,{status:'ready',width:3,height:2});
 assert.equal(validateDecodedImages(prepareImages([{mimeType:'image/png',data}]),validate),'ready');
 assert.equal(validate('image/png',data.subarray(0,24)).status,'invalid');
 assert.equal(validate('image/jpeg',data).status,'invalid');
});
test('ID02 structurally valid PNG with invalid compressed pixel data is rejected by real decoder',()=>{
 const raw=pngFixture(1,1),bad=Buffer.concat([raw.subarray(0,33),pngChunk('IDAT',Buffer.from([0,1,2,3,4])),raw.subarray(-12)]);
 assert.equal(imageContainerValid('image/png',bad),true);
 assert.equal(validateDecodedImages(prepareImages([{mimeType:'image/png',data:bad}]),validate),'invalid');
});
test('ID03 animation, appended bytes, CRC errors, dimension bomb and no decoder fail closed',()=>{
 const raw=pngFixture(1,1),bad=Buffer.from(raw);bad[35]^=1;
 const animated=Buffer.concat([raw.subarray(0,33),pngChunk('acTL',Buffer.from([0,0,0,2,0,0,0,0])),raw.subarray(33)]);
 const h=Buffer.alloc(13);h.writeUInt32BE(8193);h.writeUInt32BE(1,4);h[8]=8;h[9]=2;
 const huge=Buffer.concat([raw.subarray(0,8),pngChunk('IHDR',h),raw.subarray(33)]);
 for(const data of [bad,animated,huge,Buffer.concat([raw,Buffer.from('trailing')])])assert.equal(imageContainerValid('image/png',data),false);
 assert.equal(validateDecodedImages(prepareImages([{mimeType:'image/png',data:raw}]),undefined),'unavailable');
});
test('ID04 WebP either decodes with installed Microsoft codec or explicitly fails unavailable',()=>{
 assert.equal(imageContainerValid('image/webp',webp),true);
 const actual=validate('image/webp',webp);
 if(actual.status==='unavailable'){
  console.log('ID04 WEBP_CODEC_UNAVAILABLE: fail closed, WebP positive acceptance not established on this runner');
  assert.equal(validateDecodedImages(prepareImages([{mimeType:'image/webp',data:webp}]),validate),'unavailable');
 }else{
  assert.deepEqual(actual,{status:'ready',width:3,height:2});
  console.log('ID04 WEBP_CODEC_AVAILABLE: real pixel decode passed');
 }
});
