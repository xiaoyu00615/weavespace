import type {PrimaryPageCapability,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';

export const PLUGIN_MANAGER_DESCRIPTOR:PrimaryPageDescriptor=Object.freeze({
 id:'plugins',title:'插件',position:'top',order:2,apiVersion:1,
});

/** The trusted Shell composition root supplies the existing manager view.
 * This module refuses normal and forced deactivation; trusted owner registration remains host-owned.
 */
export function createPluginManagerClientModule(render:()=>unknown):PluginModule{
 const page:PrimaryPageCapability={...PLUGIN_MANAGER_DESCRIPTOR,render};
 return {canDeactivate:()=>false,capabilities:{'workspace.primary-page':page}};
}
