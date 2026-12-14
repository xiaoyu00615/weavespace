import { projectLabelOf } from '../state/doc-identity';
import {hasSelectedPaneResource,paneResourcesOf} from '../resource-views/workspace-resource-state.ts';
import { listPanes } from '../state/layout-tree';
import { useWorkspace } from '../state/WorkspaceContext';

/** 底部状态栏：工作模式、最近提示、当前文档与窗格。 */
export function StatusBar() {
  const { state } = useWorkspace();
  const currentGroup = state.viewGroups[state.focusedGroupId];
  const selected=paneResourcesOf(state).selected.find(v=>v.groupId===state.focusedGroupId);
  const resource=paneResourcesOf(state).views.find(v=>v.viewInstanceId===selected?.viewInstanceId);
  const id = hasSelectedPaneResource(state)?null:currentGroup?.activeViewInstanceId;
  const activeDocId = id ? state.viewInstances[id]?.docId : null;
  const tab = state.tabs.find((item) => item.docId === activeDocId) ?? null;
  const live = state.mode === 'live';
  const tabProject = projectLabelOf(state.projects, tab?.projectId ?? null);
  const document = tab ? [tabProject, tab.path].filter(Boolean).join(' / ') : null;
  const count = listPanes(state.layoutTree).length;
  const split = count === 2 && state.layoutTree.root.type === 'split' && state.layoutTree.root.orientation === 'horizontal'
    ? Math.round(state.layoutTree.root.ratio * 100)
    : null;
  const layoutInfo = split === null ? `${count} 个窗格` : `${split}% / ${100 - split}%`;

  return (
    <footer className="statusbar" aria-label="状态栏">
      <span className={live ? 'statusbar__badge statusbar__badge--live' : 'statusbar__badge'}>
        {live ? '真实文件 · 保存会写盘' : '演示 · 不写盘'}
      </span>
      <span className="statusbar__notice" title={state.notice}>{state.notice}</span>
      <span className="statusbar__spacer" />
      {resource&&<span className="statusbar__document" title={resource.reference.path}>{resource.reference.path} · 只读</span>}
      {tab && document && (
        <>
          <span className="statusbar__document" title={document}>{document}</span>
          <span className="statusbar__item statusbar__detail" title={tab.sessionId
            ? `${tab.buffer.length} 字符 · 会话 ${tab.sessionId} · rev ${tab.revision}`
            : `${tab.buffer.length} 字符`}>{tab.buffer.length} 字符</span>
          <span className={tab.dirty ? 'statusbar__item statusbar__dirty' : 'statusbar__item'}>
            {tab.saving ? '保存中' : tab.dirty ? '未保存' : tab.mode === 'live' ? '已保存' : '已同步'}
          </span>
        </>
      )}
      <span className="statusbar__item statusbar__layout" title={`${count} 个可见窗格`}>{layoutInfo}</span>
    </footer>
  );
}
