import {isBinaryPreviewExtension} from './readonly-preview.ts';
/** Syntax only. The trusted Host must still verify the exact project/tree anchor. */
function segments(path:string):boolean{
 const parts=path.split('/');
 return parts.length<=32&&parts.every(p=>p&&p!=='.'&&p!=='..'&&!p.endsWith('.')&&!p.endsWith(' ')&&p.toLowerCase()!=='.weavespace'&&!/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p));
}
export function localRasterReference(raw:string):string|null{
 if(typeof raw!=='string'||raw.length===0||raw.length>512||/[\u0000-\u0020\u007f-\u009f\\:%?#<>"|*()]/.test(raw))return null;
 const path=raw.startsWith('./')?raw.slice(2):raw;
 if(!segments(path))return null;
 return isBinaryPreviewExtension(path.slice(path.lastIndexOf('.')))?raw:null;
}
/** Join a trusted document's project-relative parent to a descendant reference.
 * Never URL-decode, resolve '..', accept a drive, or derive a file anchor.
 */
export function relatedRasterPath(documentPath:string,reference:string):string|null{
 if(!localRasterReference(reference)||typeof documentPath!=='string'||!documentPath||documentPath.length>4096||/[\u0000-\u001f\u007f-\u009f\\:%?#<>"|*]/.test(documentPath)||!segments(documentPath))return null;
 const dir=documentPath.slice(0,documentPath.lastIndexOf('/')+1);
 const path=dir+(reference.startsWith('./')?reference.slice(2):reference);
 return path.length<=4096?path:null;
}

/** Read-only projection: no filesystem path, token, anchor or Host client. */
export type RelatedResourceSnapshot={readonly reference:string;readonly status:'loading'|'ready'|'error';readonly bytes?:Uint8Array};
export interface RelatedResourceViewPort{
 getState():RelatedResourceSnapshot|null;
 subscribe(listener:()=>void):()=>void;
 open(reference:string):Promise<boolean>;
 close():void;
}
