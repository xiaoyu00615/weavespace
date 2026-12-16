import { WorkbenchPageFrame } from './WorkbenchPageFrame.tsx';
import { PluginPanel } from './PluginPanel';

type SectionKey = 'plugins';

const SECTIONS: Record<SectionKey, { title: string; description: string }> = {
  plugins: { title: '插件', description: '查看本机已注册的插件及其能力，按需启用或停用。' },
};

/** Core-owned pages that have not migrated yet remain thin compatibility sections. */
export function WorkbenchSectionPage({section}:{section:SectionKey}){
 const {title,description}=SECTIONS[section];
 return <WorkbenchPageFrame title={title} description={description} identity={section} kind={section}>
  <PluginPanel/>
 </WorkbenchPageFrame>;
}
