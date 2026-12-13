/** Probe only fixed synthetic pixels. A successful probe never replaces real-image validation. */
import type {ImageDecoder,ImageInput} from './ai-image-attachment.ts';
const sample='UklGRjQAAABXRUJQVlA4TCgAAAAvAkAAAC8gEEjaH3qN+RcQFPk/2vwHH0QCg0K2EeDQvQSncBH9j2MF';
export type WebpAdmission='ready'|'unavailable'|'unconfirmed';
export function checkIncomingWebpCodec(images:readonly ImageInput[],decode:ImageDecoder|undefined):WebpAdmission{
 if(!images.some(x=>x.mimeType==='image/webp'))return 'ready';
 if(!decode)return 'unavailable';
 try{
  const result=decode('image/webp',Buffer.from(sample,'base64'));
  if(result?.status==='unavailable')return 'unavailable';
  return result?.status==='ready'&&result.width===3&&result.height===2?'ready':'unconfirmed';
 }catch{return 'unconfirmed';}
}
