import { useDocumentActions } from '../state/DocumentActionsContext';
import { projectLabelOf } from '../state/doc-identity';
import { useQuickFile } from '../state/QuickFileContext';
import { useWorkspace } from '../state/WorkspaceContext';

/**
 * 全局标签：切换活动文档、关闭标签（关闭规则由动作层按模式判定）。
 *
 * 这一轮仍是**全局**列表（E1）：它列出所有打开的文档，不按窗格分组——
 * 独立的组内标签栏与单实例关闭按钮留给 B4-R4。但"点击标签"的语义已经变了：
 * 它把文档激活到**当前聚焦组**，而不是旧版那个二选一的 `focusedPane`。
 */
export function TabStrip() {
  const { state, dispatch } = useWorkspace();
  const actions = useDocumentActions();
  const quick = useQuickFile();
  /*
   * 活动文档来自焦点组（E 项）。`focusedPane` 只有两个槽，第三、第四格会被
   * 折叠成 primary——那正是"当前标签高亮错了一格"的来源。
   */
  const focusedGroup = state.viewGroups[state.focusedGroupId] ?? null;
  const focusedInstanceId = focusedGroup?.activeViewInstanceId ?? null;
  const activeDocId =
    focusedInstanceId === null ? null : (state.viewInstances[focusedInstanceId]?.docId ?? null);

  if (state.tabs.length === 0) {
    return (
      <div className="tabs tabs--empty">
        尚未打开文档 · 从左侧文件树选择
        {state.mode === 'live' ? '（真实文件）' : '（演示）'}
      </div>
    );
  }

  return (
    <div className="tabs" role="tablist" aria-label="已打开文档">
      {state.tabs.map((tab) => {
        const active = tab.docId === activeDocId;
        // 跨项目同名文件必须可区分：标签上显式标注项目名（G2-07）
        const projectLabel = projectLabelOf(state.projects, tab.projectId);
        return (
          <div key={tab.docId} className={active ? 'tab tab--active' : 'tab'}>
            <button
              type="button"
              role="tab"
              aria-selected={active}
              className="tab__label"
              onClick={() => {
                // 切到文档标签 = 离开 Quick File 预览（文件本身仍保留在左列）
                quick.deactivate();
                dispatch({ type: 'ACTIVATE_TAB', docId: tab.docId });
                /*
                 * 焦点组里还没有这一格的实例（或实例还是 pending）时，走生产动作
                 * 真的把它放进去 / 绑上这一格自己的 Host View（D / E1）。
                 * 已经绑好时这个动作是零请求的幂等调用。
                 */
                void actions.bindDocToGroup(tab.docId, state.focusedGroupId);
              }}
            >
              {projectLabel && <span className="tab__project">{projectLabel}</span>}
              {tab.title}
              {tab.dirty && (
                <span
                  className="tab__dirty"
                  title={
                    tab.mode === 'live' ? '有未保存的真实文件修改' : '有未保存的演示修改'
                  }
                />
              )}
              {tab.mode === 'live' && <span className="tab__mode">真实</span>}
            </button>
            <button
              type="button"
              className="tab__close"
              aria-label={`关闭 ${tab.title}`}
              onClick={() => void actions.closeTab(tab.docId)}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
