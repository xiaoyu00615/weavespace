import {BINARY_PREVIEW_MAX_BYTES} from '../../../../packages/contracts/readonly-preview.ts';

export interface ResourceViewLimits{
 readonly views:number;readonly concurrent:number;readonly itemBytes:number;
 readonly encodedBytes:number;readonly itemPixels:number;readonly totalPixels:number;
}
export const RESOURCE_VIEW_LIMITS:ResourceViewLimits=Object.freeze({
 views:16, concurrent:2, itemBytes:BINARY_PREVIEW_MAX_BYTES,
 encodedBytes:64*1024*1024, itemPixels:40_000_000, totalPixels:96_000_000,
});
export interface RasterSize{readonly width:number;readonly height:number}
/** A conservative RGBA pixel reservation per view, not a browser heap limit. */
export function measuredPixels(size:RasterSize|null,limits:ResourceViewLimits):number|null{
 if(!size||!Number.isSafeInteger(size.width)||!Number.isSafeInteger(size.height)||size.width<1||size.height<1)return null;
 const pixels=size.width*size.height;
 return Number.isSafeInteger(pixels)&&pixels<=limits.itemPixels?pixels:null;
}
