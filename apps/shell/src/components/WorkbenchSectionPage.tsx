import { WorkbenchPageFrame } from './WorkbenchPageFrame.tsx';
import type { CoreNavKey } from '../state/types';
import { PluginPanel } from './PluginPanel';
import { TrashPanel } from './TrashPanel';

type SectionKey = Exclude<CoreNavKey, 'projects'>;

const SECTIONS: Record<SectionKey, { title: string; description: string }> = {
  trash: { title: '回收区', description: '查看当前项目的回收记录，并将可以恢复的项目放回原位置。' },
  plugins: { title: '插件', description: '查看本机已注册的插件及其能力，按需启用或停用。' },
  diagnostics: { title: '诊断', description: '查看工作台当前状态，按需检查本机 Host 连接，不扫描或修改文件。' },
};

import { DiagnosticCenter } from '../diagnostics/DiagnosticCenter.tsx';

/** 一级页面只替换可见区域；项目工作台的组件和状态由 Shell 保留。 */
export function WorkbenchSectionPage({section}:{section:SectionKey}){
 const {title,description}=SECTIONS[section];
 return <WorkbenchPageFrame title={title} description={description} identity={section} kind={section}>
  {section==='trash'?<TrashPanel/>:section==='plugins'?<PluginPanel/>:<DiagnosticCenter/>}
 </WorkbenchPageFrame>;
}
