/** Trusted bundled plugin edit transform, separate from declarative document.tools.
 * Input contains only a bounded local buffer and UTF-16 selection, no file identity,
 * permission, Host API, persistence or DOM. Implementations are synchronous.
 */
export const DOCUMENT_EDIT_COMMAND_CAPABILITY='document.edit-commands';
export const DOCUMENT_EDIT_MAX_LENGTH=1024*1024;
export interface DocumentSelection {
 readonly start:number;
 readonly end:number;
 readonly direction:'forward'|'backward'|'none';
}
export interface DocumentEditInput {
 readonly text:string;
 readonly selection:DocumentSelection;
}
export interface DocumentEditPatch {
 readonly start:number;
 readonly end:number;
 readonly text:string;
 readonly selection:DocumentSelection;
}
export interface DocumentEditCommandCapability {
 readonly apiVersion:1;
 readonly handlers:Readonly<Record<string,(input:DocumentEditInput)=>DocumentEditPatch|null>>;
}
