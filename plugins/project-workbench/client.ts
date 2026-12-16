import type {PrimaryPageCapability,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import {WORKBENCH_REGIONS} from '../../packages/contracts/project-workbench-regions.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';

export const PROJECT_WORKBENCH_DESCRIPTOR:PrimaryPageDescriptor=Object.freeze({
 id:'projects',title:'项目',position:'top',order:0,apiVersion:1,
});

/** Trusted render port; Core protects this recovery-critical page, not its child plugins. */
export function createProjectWorkbenchClientModule(render:()=>unknown):PluginModule{
 const page:PrimaryPageCapability={...PROJECT_WORKBENCH_DESCRIPTOR,render};
 return {canDeactivate:()=>false,capabilities:{'workspace.primary-page':page,'workspace.page-region':WORKBENCH_REGIONS}};
}
