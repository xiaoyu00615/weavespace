import type {PrimaryPageContribution} from '../capabilities/primary-pages.ts';
import {RetainedPrimaryPageContent} from './PrimaryPageContent';
import {PluginManagerRecovery} from './PluginManagerRecovery';
import {WorkbenchPageFrame} from './WorkbenchPageFrame.tsx';

type SectionKey='plugins';
const SECTIONS:Record<SectionKey,{title:string;description:string}>= {
 plugins:{title:'插件',description:'查看本机已注册的插件及其能力，按需启用或停用。'},
};

/** Transitional Core route: render the trusted page contribution or its independent recovery surface. */
export function WorkbenchSectionPage({section,page,attempt=0,onRetry}:{section:SectionKey;page?:PrimaryPageContribution;attempt?:number;onRetry():void}){
 const {title,description}=SECTIONS[section];
 const recovery=<PluginManagerRecovery onRetry={onRetry}/>;
 return <WorkbenchPageFrame title={title} description={description} identity={section+':'+attempt} kind={section}>
  {page
   ?<RetainedPrimaryPageContent key={page.key+':'+attempt} page={page} fallback={recovery} onFailure={()=>{}}/>
   :recovery}
 </WorkbenchPageFrame>;
}
