import { BINARY_PREVIEW_MAX_BYTES } from '../../packages/contracts/readonly-preview.ts';
export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';
/** Signature and extension must agree. No SVG, HTML, URL or executable formats. */
export function imageMimeOf(path: string, bytes: Uint8Array): ImageMime | null {
  if (bytes.byteLength === 0 || bytes.byteLength > BINARY_PREVIEW_MAX_BYTES) return null;
  const extension=path.slice(path.lastIndexOf('.')).toLowerCase();
  const matches=(signature: readonly number[],offset=0)=>bytes.length>=offset+signature.length && signature.every((v,i)=>bytes[offset+i]===v);
  if(extension==='.png'&&matches([137,80,78,71,13,10,26,10]))return 'image/png';
  if((extension==='.jpg'||extension==='.jpeg')&&matches([255,216,255]))return 'image/jpeg';
  if(extension==='.webp'&&matches([82,73,70,70])&&matches([87,69,66,80],8))return 'image/webp';
  return null;
}
