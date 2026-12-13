/** Renderer-safe, versioned image input wire contract. Not an authority grant. */
export const AI_IMAGE_INPUT_PROTOCOL=1 as const;
export const AI_IMAGE_INPUT_MAX_COUNT=4;
export const AI_IMAGE_INPUT_MAX_BYTES=5*1024*1024;
export const AI_IMAGE_INPUT_TOTAL_BYTES=10*1024*1024;
// Per-image Base64 padding adds at most three characters. Reserve bounded JSON/text overhead.
export const AI_IMAGE_INPUT_BODY_BYTES=4*Math.ceil(AI_IMAGE_INPUT_TOTAL_BYTES/3)+AI_IMAGE_INPUT_MAX_COUNT*4+512*1024;
export type AiImageMime='image/png'|'image/jpeg'|'image/webp';
export interface AiImageWire {readonly mimeType:AiImageMime;readonly base64:string}
export interface AiImageSendPayload {
 readonly imageProtocol:typeof AI_IMAGE_INPUT_PROTOCOL;
 readonly images:readonly AiImageWire[];
}
export function isAiImageMime(value:unknown):value is AiImageMime{
 return value==='image/png'||value==='image/jpeg'||value==='image/webp';
}
