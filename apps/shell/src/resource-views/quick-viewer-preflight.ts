import type {ViewerCapability} from '../../../../packages/contracts/types.ts';
import type {QuickFile} from '../state/quick-file.ts';
/** Plugin failure is local; do not leak its error detail or render invalid bytes. */
export function inspectQuickViewer(viewer:Pick<ViewerCapability,'acceptsBytes'|'inspectBytes'>,file:Pick<QuickFile,'name'|'bytes'>){
 try{return viewer.acceptsBytes===true&&file.bytes?viewer.inspectBytes?.(file.name,file.bytes)??null:null;}
 catch{return null;}
}
