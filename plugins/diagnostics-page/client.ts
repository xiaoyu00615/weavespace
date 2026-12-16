import type {PrimaryPageCapability,PrimaryPageDescriptor} from '../../packages/contracts/types.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';

export const DIAGNOSTICS_PAGE_DESCRIPTOR:PrimaryPageDescriptor=Object.freeze({
 id:'diagnostics',title:'诊断',position:'top',order:3,apiVersion:1,
});

/** The trusted composition root supplies the existing view; registration does not render or read logs. */
export function createDiagnosticsPageClientModule(render:()=>unknown):PluginModule{
 const page:PrimaryPageCapability={...DIAGNOSTICS_PAGE_DESCRIPTOR,render};
 return {capabilities:{'workspace.primary-page':page}};
}
