import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageMimeOf } from '../../plugins/image-viewer/format.ts';
import { BINARY_PREVIEW_MAX_BYTES,isBinaryPreviewExtension } from '../../packages/contracts/readonly-preview.ts';
test('IMG-01 exact raster signatures and extensions',()=>{
  const png=new Uint8Array([137,80,78,71,13,10,26,10]);
  const jpeg=new Uint8Array([255,216,255]);
  const webp=new Uint8Array([82,73,70,70,0,0,0,0,87,69,66,80]);
  assert.equal(imageMimeOf('a.PNG',png),'image/png');
  assert.equal(imageMimeOf('a.jpg',jpeg),'image/jpeg');
  assert.equal(imageMimeOf('a.jpeg',jpeg),'image/jpeg');
  assert.equal(imageMimeOf('a.webp',webp),'image/webp');
  assert.equal(imageMimeOf('a.jpg',png),null);
  assert.equal(imageMimeOf('a.webp',webp.subarray(0,4)),null);
  assert.equal(imageMimeOf('a.svg',png),null);
  assert.equal(imageMimeOf('a.png',new TextEncoder().encode('<html>')),null);
});
test('IMG-02 bounded binary input and unsupported formats',()=>{
  assert.equal(imageMimeOf('a.png',new Uint8Array(0)),null);
  assert.equal(imageMimeOf('a.png',new Uint8Array(BINARY_PREVIEW_MAX_BYTES+1)),null);
  assert.equal(isBinaryPreviewExtension('.PNG'),true);
  assert.equal(isBinaryPreviewExtension('.svg'),false);
});
