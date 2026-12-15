import type { LocalProfileStore, PrimaryPageCapability, PrimaryPageDescriptor } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import { ProfilePage, USER_PATH } from './profile-page.tsx';
export const PROFILE_PAGE_DESCRIPTOR:PrimaryPageDescriptor=Object.freeze({id:'profile',title:'个人资料',position:'bottom',order:100,apiVersion:1,iconPath:USER_PATH});
export function createProfileClientModule(store:LocalProfileStore):PluginModule{
 const page:PrimaryPageCapability={...PROFILE_PAGE_DESCRIPTOR,render:()=> <ProfilePage store={store}/>};
 return {capabilities:{'workspace.primary-page':page}};
}
