/** DOC-TOOLS-01: declarative, owner-local presentation contract.
 * No callbacks, DOM, storage, paths, document bodies or execution authority.
 * Command execution/shortcut arbitration are separately gated in DOC-TOOLS-02.
 */
export const DOCUMENT_TOOLS_CAPABILITY='document.tools';
export const DOCUMENT_TOOLS_API=1;
export type DocumentToolMode='editor'|'preview';
export type DocumentToolKind='edit'|'view'|'help';
export type DocumentToolPlacement='top'|'left'|'context';
export interface DocumentToolCommand {
 readonly id:string;
 readonly label:string;
 readonly kind:DocumentToolKind;
 readonly modes:readonly DocumentToolMode[];
 readonly icon?:string;
 /** Declarative candidate only; never registers a global key listener. */
 readonly shortcut?:string;
}
export interface DocumentToolMenu {
 readonly id:string;
 readonly label:string;
 readonly order:number;
 /** Local command ids; not cross-owner or global command names. */
 readonly groups:readonly (readonly string[])[];
}
export interface DocumentToolGroup {
 readonly id:string;
 readonly label:string;
 readonly order:number;
 readonly placement:DocumentToolPlacement;
 readonly commands:readonly string[];
}
export interface DocumentToolHelp {
 readonly id:string;
 readonly title:string;
 /** Plain text, never rendered as HTML. */
 readonly body:string;
 readonly example?:string;
 /** Optional future insert action references an existing local edit command. */
 readonly insertCommand?:string;
}
export interface DocumentToolsCapability {
 readonly apiVersion:1;
 readonly extensions:readonly string[];
 /** Only considered when the trusted Shell explicitly selects this text fallback. */
 readonly textFallback?:true;
 readonly commands:readonly DocumentToolCommand[];
 readonly menus?:readonly DocumentToolMenu[];
 readonly toolbars?:readonly DocumentToolGroup[];
 readonly help?:readonly DocumentToolHelp[];
}
export interface DocumentToolsContext {
 readonly extension:string;
 readonly kind:'text'|'binary';
 readonly mode:DocumentToolMode;
 readonly writable:boolean;
}
export interface DocumentToolsContribution {
 readonly owner:string;
 readonly bundle:DocumentToolsCapability;
}
