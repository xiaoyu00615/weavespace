import type {ViewerCapability} from '../../../../packages/contracts/types.ts';
import type {QuickFile} from '../state/quick-file.ts';
/** Extract the existing local preflight for the audit negative control. */
export function inspectQuickViewer(viewer:Pick<ViewerCapability,'acceptsBytes'|'inspectBytes'>,file:Pick<QuickFile,'name'|'bytes'>){
 return viewer.acceptsBytes===true&&file.bytes?viewer.inspectBytes?.(file.name,file.bytes)??null:null;
}
