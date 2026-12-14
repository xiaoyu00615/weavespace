/** Initial document shortcut policy. No global listeners or side effects.
 * Only explicitly audited format chords are enabled in v1; all other
 * plugin candidates remain callable via menu/toolbar, not keyboard.
 */
export interface DocumentShortcutEvent {
 readonly key:string;
 readonly ctrlKey:boolean;
 readonly metaKey:boolean;
 readonly altKey:boolean;
 readonly shiftKey:boolean;
 readonly defaultPrevented:boolean;
 readonly isComposing:boolean;
 readonly keyCode:number;
 readonly repeat:boolean;
 readonly altGraph:boolean;
}
export interface ShortcutCandidate {readonly key:string;readonly shortcut?:string;readonly available:boolean}
export type ShortcutDecision={readonly kind:'none'|'reserved'|'conflict'}|{readonly kind:'history';readonly direction:'undo'|'redo'}|{readonly kind:'command';readonly key:string};
export function canonicalDocumentShortcut(value:string):string|null{
 if(typeof value!=='string'||value.length>32)return null;
 const parts=value.split('+'),key=parts.pop();
 if(!key||!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(key))return null;
 const mods=['Ctrl','Meta','Alt','Shift'];
 if(parts.length===0||parts.some(p=>!mods.includes(p))||new Set(parts).size!==parts.length)return null;
 return [...mods.filter(m=>parts.includes(m)),key].join('+');
}
const audited=new Set(['Ctrl+B','Ctrl+I','Meta+B','Meta+I']);
export function resolveDocumentShortcut(event:DocumentShortcutEvent,candidates:readonly ShortcutCandidate[],context:{readonly editorTarget:boolean;readonly modalOpen:boolean;readonly composing:boolean;readonly managedHistory:boolean}):ShortcutDecision{
 if(!context.editorTarget||context.modalOpen||context.composing||event.defaultPrevented||event.isComposing||event.keyCode===229||event.altGraph)return {kind:'none'};
 if(!(event.ctrlKey||event.metaKey)||event.ctrlKey&&event.metaKey||event.altKey)return {kind:'none'};
 const key=event.key.toUpperCase(),mod=event.ctrlKey?'Ctrl':'Meta',chord=mod+'+'+(event.shiftKey?'Shift+':'')+key;
 // Save (including existing shifted variant), native clipboard/select-all,
 // browser/workbench and navigation chords are never plugin-dispatched.
 if(key==='S'||['A','C','X','V'].includes(key))return {kind:'reserved'};
 if(key==='Z'||key==='Y'){
  if(!context.managedHistory)return {kind:'reserved'};
  if(key==='Z')return {kind:'history',direction:event.shiftKey?'redo':'undo'};
  if(!event.shiftKey)return {kind:'history',direction:'redo'};
  return {kind:'reserved'};
 }
 if(!audited.has(chord))return {kind:'reserved'};
 const matching=candidates.filter(c=>c.shortcut!==undefined&&canonicalDocumentShortcut(c.shortcut)===chord);
 if(matching.length>1)return {kind:'conflict'};
 if(event.repeat||matching.length!==1||!matching[0].available)return {kind:'none'};
 return {kind:'command',key:matching[0].key};
}
