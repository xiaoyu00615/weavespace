import { useDocumentActions } from '../state/DocumentActionsContext';
import { isQuickFileVisible, useQuickFile } from '../state/QuickFileContext';
import { useWorkspace } from '../state/WorkspaceContext';
import { DEMO_PROJECT_NAME } from '../data/demo-project';
import { dormantGroupIds, legacyExpressible, legacySnapshotGaps, planShowGroup } from '../state/layout-operations';
import { listPanes } from '../state/layout-tree';

/** 顶部上下文工具栏：模式切换、布局切换、保存、辅助面板开关。 */
export function DocumentToolbar() {
  const { state, dispatch } = useWorkspace();
  const actions = useDocumentActions();
  const quick = useQuickFile();
  // Quick File 预览期间不提供任何保存入口：它不是可保存的文档
  const quickVisible = isQuickFileVisible(quick.state);
  /*
   * 活动文档来自**焦点组**（E 项）：`focusedGroupId → 活动实例 → DocTab`。
   *
   * 这是"点第三个窗格却保存了 primary 文档"的唯一根治办法：`focusedPane` 只有
   * primary/secondary 两个值，第三、第四格在它那里一律被折叠成 primary。
   */
  const focusedGroup = state.viewGroups[state.focusedGroupId] ?? null;
  const focusedInstanceId = focusedGroup?.activeViewInstanceId ?? null;
  const activeDocId =
    focusedInstanceId === null ? null : (state.viewInstances[focusedInstanceId]?.docId ?? null);
  const activeTab = activeDocId === null ? null : (state.tabs.find((tab) => tab.docId === activeDocId) ?? null);
  const live = state.mode === 'live';
  // 多项目：标题显示当前项目；不做成项目下拉（项目列表在左侧同时可见）
  const multi = live && state.workspaceMode === 'multi';
  const activeProject = multi
    ? state.projects.find((project) => project.projectId === state.activeProjectId)
    : undefined;
  const projectLabel = multi
    ? (activeProject?.name ?? '多项目工作区')
    : live
      ? '本地测试项目'
      : DEMO_PROJECT_NAME;

  const paneCount = listPanes(state.layoutTree).length;
  /** 旧布局接口只在 V1 还能完整表达的布局上可用（否则按钮明确禁用）。 */
  const legacyUsable = legacyExpressible(state);
  /*
   * 披露判据（R4-01 / G 项）与**写入**判据分开：
   *
   * - `shape`：三格以上 / 上下分屏 / 比例不可量化 → _shape_ 写不下，写入守卫会
   *   拒绝写，旧快照一个字节都不动；
   * - `membership`：某一格里有多个标签 → "这一格有哪些标签、什么顺序"V1 里没有字段
   *   可写；按严格策略（G 项方案 A）写入同样跳过，旧快照保持原样，这段期间新开的
   *   文档不会进入旧版快照，刷新后它们回到「已打开文档」里。
   *
   * 两种情况都必须如实说，不能让用户以为"布局已经被完整记住了"。
   */
  const gaps = legacySnapshotGaps(state);
  const advanced = gaps.shape || gaps.membership;
  const advancedTitle =
    gaps.shape && gaps.membership
      ? '当前布局（三格以上或上下分屏）无法被旧版快照记录：自动保存不会覆盖已有的有效快照，刷新后回到上次保存的形状；某一格里的多个标签也不写进记录，刷新后会回到「已打开文档」（磁盘文件不受影响）'
      : gaps.shape
        ? '当前布局（三格以上或上下分屏）无法被旧版快照完整记录：自动保存不会覆盖已有的有效快照，刷新页面后布局会回到上次保存的形状'
        : '某一格里的多个标签不会被旧版快照记录：这段期间布局改动不会覆盖已保存的快照（刷新后回到上次保存的形状），组内标签与顺序也不恢复，这些文档会回到「已打开文档」里（记录与磁盘文件都在，可以重新放进来）';
  /** 有内容的休眠组：不给入口就永远找不回来（A4）。 */
  const dormant = dormantGroupIds(state).filter(
    (groupId) => (state.viewGroups[groupId]?.viewInstanceIds.length ?? 0) > 0,
  );

  const restoreGroup = (groupId: string) => {
    const plan = planShowGroup(state, { groupId, targetGroupId: state.focusedGroupId });
    if (!plan.ok) {
      dispatch({ type: 'NOTICE', message: '当前布局无法恢复该窗格（已达窗格上限或目标不可见）' });
      return;
    }
    dispatch(plan.action);
    const group = state.viewGroups[groupId];
    const instanceId = group?.activeViewInstanceId ?? null;
    const docId = instanceId === null ? null : (state.viewInstances[instanceId]?.docId ?? null);
    if (docId !== null) void actions.bindDocToGroup(docId, groupId);
  };

  const dormantTitle = (groupId: string): string => {
    const instanceId = state.viewGroups[groupId]?.activeViewInstanceId ?? null;
    const docId = instanceId === null ? null : (state.viewInstances[instanceId]?.docId ?? null);
    return (docId === null ? null : state.tabs.find((tab) => tab.docId === docId)?.title) ?? '空窗格';
  };

  return (
    <header className="toolbar" role="toolbar" aria-label="工作台工具栏">
      <div className="toolbar__left">
        <span className="toolbar__project">{projectLabel}</span>
        <span
          className={live ? 'badge badge--live' : 'badge badge--demo'}
          title={live ? '真实文件：保存会写入本机测试项目' : '所有内容均为内置演示数据'}
        >
          {live ? '真实文件' : '演示模式'}
        </span>
      </div>

      <div className="toolbar__group" role="group" aria-label="模式">
        <button
          type="button"
          className={!live ? 'chip chip--active' : 'chip'}
          aria-pressed={!live}
          onClick={() => void actions.switchMode('demo')}
          title="使用内置演示数据，不写盘"
        >
          演示
        </button>
        <button
          type="button"
          className={live ? 'chip chip--active' : 'chip'}
          aria-pressed={live}
          onClick={() => void actions.switchMode('live')}
          title="读取本机测试项目（需要先启动 apps/server）"
        >
          真实文件
        </button>
      </div>

      <div className="toolbar__group" role="group" aria-label="布局">
        <button
          type="button"
          className={paneCount <= 1 ? 'chip chip--active' : 'chip'}
          aria-pressed={paneCount <= 1}
          disabled={!legacyUsable}
          title={
            legacyUsable
              ? '只保留一个窗格（其余窗格收起，文档与草稿都保留）'
              : '当前是多窗格布局：用窗格标题栏的「收起窗格」逐个收起'
          }
          onClick={() => dispatch({ type: 'SET_LAYOUT', layout: 'single' })}
        >
          单视图
        </button>
        <button
          type="button"
          className={paneCount === 2 ? 'chip chip--active' : 'chip'}
          aria-pressed={paneCount === 2}
          disabled={!legacyUsable || paneCount > 1}
          title={
            legacyUsable
              ? '在左格右侧再开一格（新窗格默认显示同一份文档）'
              : '当前是多窗格布局：用窗格标题栏的「向右分屏 / 向下分屏」继续细分'
          }
          onClick={() => dispatch({ type: 'SET_LAYOUT', layout: 'vertical' })}
        >
          左右分屏
        </button>
        {paneCount === 2 && (
          <span className="toolbar__ratio" title="当前分屏比例（可拖动分隔条调整）">
            {state.splitRatio}% / {100 - state.splitRatio}%
          </span>
        )}
        {advanced && (
          <span className="chip chip--tiny" title={advancedTitle}>
            高级布局 · 暂不支持跨页面恢复
          </span>
        )}
        {dormant.map((groupId) => (
          <button
            key={groupId}
            type="button"
            className="chip chip--tiny"
            title="把这个被收起的窗格放回布局（文档、草稿与视图都还在）"
            onClick={() => restoreGroup(groupId)}
          >
            恢复窗格：{dormantTitle(groupId)}
          </button>
        ))}
      </div>

      <div className="toolbar__right">
        {quickVisible ? (
          <span
            className="chip chip--active"
            title="Quick File 只读预览：内容来自本机临时选择的文件，不写盘、不可保存"
          >
            Quick File · 只读
          </span>
        ) : (
          <button
            type="button"
            className={live ? 'chip chip--primary' : 'chip'}
            disabled={!activeTab || activeTab.saving}
            title={live ? '经 Core 条件保存到磁盘（需要版本基线）' : '演示保存：只清除未保存标记，不写磁盘'}
            onClick={() => activeTab && void actions.saveTab(activeTab.docId)}
          >
            {activeTab?.saving ? '保存中…' : live ? '保存' : '保存（演示）'}
          </button>
        )}
        <button
          type="button"
          className={state.auxCollapsed ? 'chip' : 'chip chip--active'}
          aria-pressed={!state.auxCollapsed}
          onClick={() => dispatch({ type: 'TOGGLE_AUX' })}
        >
          辅助面板
        </button>
      </div>
    </header>
  );
}
