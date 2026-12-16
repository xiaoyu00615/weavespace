import type {PrimaryPageCapability,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';

export const TRASH_PAGE_DESCRIPTOR:PrimaryPageDescriptor=Object.freeze({
 id:'trash',title:'回收区',position:'top',order:1,apiVersion:1,
});

/** The trusted composition root supplies the existing view; registration does not render or perform file operations. */
export function createTrashPageClientModule(render:()=>unknown):PluginModule{
 const page:PrimaryPageCapability={...TRASH_PAGE_DESCRIPTOR,render};
 return {capabilities:{'workspace.primary-page':page}};
}
