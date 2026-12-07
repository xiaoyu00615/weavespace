import { useEffect, useId, useRef } from 'react';
import { useCapabilities } from '../capabilities/CapabilityContext';
import { useWorkspace } from '../state/WorkspaceContext';
import type { NavKey } from '../state/types';
import { PluginPanel } from './PluginPanel';
import { TrashPanel } from './TrashPanel';

type SectionKey = Exclude<NavKey, 'projects'>;

const SECTIONS: Record<SectionKey, { title: string; description: string }> = {
  trash: { title: '回收区', description: '查看当前项目的回收记录，并将可以恢复的项目放回原位置。' },
  plugins: { title: '插件', description: '查看本机已注册的插件及其能力，按需启用或停用。' },
  diagnostics: { title: '诊断', description: '查看工作台当前状态。本页只展示现有信息，不会扫描或修改文件。' },
};

function DiagnosticsSummary() {
  const { state } = useWorkspace();
  const { registry, ready } = useCapabilities();
  const plugins = ready ? registry.list() : [];
  const readyProjects = state.projects.filter((project) => project.status === 'READY').length;
  const unavailableProjects = state.projects.filter((project) => project.status === 'UNAVAILABLE').length;

  return (
    <>
      <section className="workbench-page__card" aria-label="状态概览">
        <h2>状态概览</h2>
        <dl className="workbench-page__facts">
          <div><dt>工作模式</dt><dd>{state.mode === 'live' ? '真实文件' : '演示'}</dd></div>
          <div><dt>项目</dt><dd>{state.projects.length ? `${readyProjects} 个可用 · ${unavailableProjects} 个不可用` : '没有项目记录'}</dd></div>
          <div><dt>插件注册表</dt><dd>{ready ? `${plugins.length} 个已注册 · ${plugins.filter((plugin) => plugin.status === 'ACTIVE').length} 个已启用` : '初始化中'}</dd></div>
        </dl>
      </section>
      <section className="workbench-page__card" aria-label="最近提示">
        <h2>最近提示</h2>
        <p>{state.notice || '暂无提示。'}</p>
      </section>
    </>
  );
}

/** 一级页面只替换可见区域；项目工作台的组件和状态由 Shell 保留。 */
export function WorkbenchSectionPage({ section }: { section: SectionKey }) {
  const { dispatch } = useWorkspace();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { title, description } = SECTIONS[section];

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [section]);

  return (
    <main className="workbench-page" aria-labelledby={titleId}>
      <div className="workbench-page__inner">
        <header className="workbench-page__header">
          <div>
            <h1 id={titleId} ref={heading} tabIndex={-1}>{title}</h1>
            <p>{description}</p>
          </div>
          <button type="button" className="chip" onClick={() => {
            document.getElementById('workbench-nav-projects')?.focus();
            dispatch({ type: 'SET_NAV_KEY', key: 'projects' });
          }}>返回项目</button>
        </header>
        {section === 'trash' ? <TrashPanel /> : section === 'plugins' ? <PluginPanel /> : <DiagnosticsSummary />}
      </div>
    </main>
  );
}
