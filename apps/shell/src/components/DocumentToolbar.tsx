import { captureEditSource } from '../state/edit-source';
import {hasSelectedPaneResource} from '../resource-views/workspace-resource-state.ts';
import { isSaveShortcut } from '../commands/save-shortcut.ts';
import { createLayoutPresetStore, instantiateLayoutPreset } from '../state/layout-presets.ts';
import { getBrowserPreferenceStorage } from '../preferences/workbench-preferences.ts';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
import { isQuickFileVisible, useQuickFile } from '../state/QuickFileContext';
import { useProjectPreview } from '../state/ProjectPreviewContext.tsx';
import { useWorkspace } from '../state/WorkspaceContext';
import { DEMO_PROJECT_NAME } from '../data/demo-project';
import { dormantGroupIds, legacyExpressible, legacySnapshotGaps, planShowGroup } from '../state/layout-operations';
import { listPanes } from '../state/layout-tree';

const TOOLBAR_ICONS = {
  chevron: 'm4.5 6.5 3.5 3 3.5-3',
  layout: 'M2.5 3.5h11v9h-11zM8 3.5v9',
  panel: 'M2.5 3.5h11v9h-11zM10 3.5v9',
  project: 'M2.5 5h4l1.2 1.4h5.8v5.8H2.5zM2.5 5V3.5h4l1.4 1.3h4.2v1.6',
  save: 'M3.5 2.5h8l2 2v9h-10zM6 2.5v4h4v-4M6 13.5v-4h5v4',
} as const;

function ToolbarIcon({ name }: { name: keyof typeof TOOLBAR_ICONS }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d={TOOLBAR_ICONS[name]} fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** 顶部上下文工具栏：模式切换、布局切换、保存、辅助面板开关。 */
export function DocumentToolbar({ documentSwitcher }: { documentSwitcher: ReactNode }) {
  const { state, dispatch } = useWorkspace();
  const actions = useDocumentActions();
  const quick = useQuickFile();
  const projectPreview = useProjectPreview();
  const [open, setOpen] = useState<'mode' | 'layout' | null>(null);
  const [presetStore] = useState(() => createLayoutPresetStore(getBrowserPreferenceStorage()));
  const [layoutPresets, setLayoutPresets] = useState(() => presetStore.list());
  const modeId = useId();
  const layoutId = useId();
  const modePopover = useRef<HTMLDivElement>(null);
  const layoutPopover = useRef<HTMLDivElement>(null);
  const modeTrigger = useRef<HTMLButtonElement>(null);
  const layoutTrigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const popover = open === 'mode' ? modePopover : layoutPopover;
    const trigger = open === 'mode' ? modeTrigger : layoutTrigger;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !popover.current?.contains(event.target)) setOpen(null);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !(event.target instanceof Node) ||
          !popover.current?.contains(event.target)) return;
      event.preventDefault();
      setOpen(null);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, [open]);

  const close = (kind: 'mode' | 'layout') => {
    setOpen(null);
    (kind === 'mode' ? modeTrigger : layoutTrigger).current?.focus();
  };
  // Quick File 预览期间不提供任何保存入口：它不是可保存的文档
  const quickVisible = isQuickFileVisible(quick.state) || projectPreview.state !== null || hasSelectedPaneResource(state);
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
  const saveSource = focusedInstanceId === null || activeTab === null
    ? null
    : captureEditSource(state, activeTab.docId, focusedInstanceId);

  // Ctrl/Cmd+S must save the focused WeaveSpace document, never the browser page.
  // Keep the exact same edit-source admission guard as the visible Save button.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSaveShortcut(event)) return;
      event.preventDefault();
      if (event.repeat) return;
      const target = event.target;
      if (target instanceof Element &&
          target.closest('[role="dialog"], [aria-modal="true"], dialog[open]')) return;
      if (quickVisible || !activeTab || activeTab.saving || !saveSource) return;
      void actions.saveTab(activeTab.docId, saveSource);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions, activeTab, quickVisible, saveSource]);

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
  const advancedTitle = '复杂布局不会自动写入旧版工作区快照；可保存下方命名方案并在重启后重新应用。文档与草稿不写入布局方案。';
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

  const saveCurrentLayoutPreset = () => {
    const name = window.prompt('为当前窗格布局命名（最多 32 个字符）');
    if (name === null) return;
    const result = presetStore.save(name, state.layoutTree);
    if (!result.ok) {
      const message = result.reason === 'invalid-name' ? '布局名称不能为空且不能超过 32 个字符'
        : result.reason === 'limit' ? '最多保存 12 套布局方案'
        : result.reason === 'invalid-layout' ? '当前布局无效，未保存'
        : result.reason === 'corrupt' ? '布局方案存储数据异常，未覆盖原数据'
        : '布局方案无法写入本机设置';
      dispatch({ type: 'NOTICE', message });
      return;
    }
    setLayoutPresets(presetStore.list());
    dispatch({ type: 'NOTICE', message: `已保存布局方案“${name.trim()}”（仅保存窗格结构）` });
  };

  const applySavedLayoutPreset = (preset: (typeof layoutPresets)[number]) => {
    const result = instantiateLayoutPreset(preset.shape, state);
    if (!result.ok) {
      dispatch({ type: 'NOTICE', message: '布局方案无法应用，当前文档和窗格未改变' });
      return;
    }
    close('layout');
    dispatch({ type: 'APPLY_LAYOUT_PRESET', layoutTree: result.tree });
  };

  const removeSavedLayoutPreset = (name: string) => {
    if (!window.confirm(`删除布局方案“${name}”？不会删除文档或项目文件。`)) return;
    if (!presetStore.remove(name)) {
      dispatch({ type: 'NOTICE', message: '布局方案未能删除，本机原有设置保持不变' });
      return;
    }
    setLayoutPresets(presetStore.list());
  };

  return (
    <header className="toolbar" role="toolbar" aria-label="工作台工具栏">
      <div className="toolbar__left">
        <span className="toolbar__context-mark"><ToolbarIcon name="project" /></span>
        <span className="toolbar__project" title={projectLabel}>{projectLabel}</span>
        <div className="toolbar__disclosure" ref={modePopover}>
          <button
            ref={modeTrigger}
            type="button"
            className="toolbar__mode"
            data-mode={state.mode}
            aria-label={live ? '工作模式：真实文件' : '工作模式：演示'}
            aria-expanded={open === 'mode'}
            aria-controls={modeId}
            title={live ? '真实文件：保存会写入磁盘，点击切换工作模式' : '演示：不写磁盘，点击切换工作模式'}
            onClick={() => setOpen(open === 'mode' ? null : 'mode')}
          >
            <span className="toolbar__mode-dot" aria-hidden="true" />
            <span className="toolbar__mode-label">{live ? '真实文件' : '演示'}</span>
            <ToolbarIcon name="chevron" />
          </button>
          <div id={modeId} className="toolbar__popover toolbar__popover--start" role="group" aria-label="模式" hidden={open !== 'mode'}>
            <div className="toolbar__popover-title">工作模式</div>
            <button type="button" className="toolbar__option" aria-pressed={live} onClick={() => {
              close('mode'); if (!live) void actions.switchMode('live');
            }}>真实文件</button>
            <p className="toolbar__detail">读取本机项目，保存会写入磁盘。</p>
            <button type="button" className="toolbar__option" aria-pressed={!live} onClick={() => {
              close('mode'); if (live) void actions.switchMode('demo');
            }}>演示</button>
            <p className="toolbar__detail">使用内置示例，不写入磁盘。</p>
          </div>
        </div>
      </div>

      <div className="toolbar__documents">{documentSwitcher}</div>

      <div className="toolbar__right">
        {quickVisible ? (
          <span className="toolbar__readonly" title="只读资源不可保存">只读预览</span>
        ) : (
          <button
            type="button"
            className="toolbar__save"
            data-dirty={activeTab?.dirty ? 'true' : undefined}
            disabled={!activeTab || activeTab.saving}
            title={live ? '保存到磁盘' : '演示保存：只清除未保存标记，不写磁盘'}
            aria-label={activeTab?.saving ? '保存中' : live ? '保存' : '保存（演示）'}
            onClick={() => activeTab && saveSource && void actions.saveTab(activeTab.docId, saveSource)}
          >
            <ToolbarIcon name="save" />
            <span className="toolbar__save-label">{activeTab?.saving ? '保存中…' : live ? '保存' : '保存（演示）'}</span>
          </button>
        )}
        <div className="toolbar__disclosure" ref={layoutPopover}>
          <button
            ref={layoutTrigger}
            type="button"
            className="toolbar__icon toolbar__icon--layout"
            aria-label="布局"
            aria-expanded={open === 'layout'}
            aria-controls={layoutId}
            title="工作区布局与收起的窗格"
            onClick={() => setOpen(open === 'layout' ? null : 'layout')}
          >
            <ToolbarIcon name="layout" />
            <span className="toolbar__layout-label">布局</span>
            {advanced && <span aria-hidden="true" className="toolbar__layout-dot" />}
          </button>
          <div id={layoutId} className="toolbar__popover toolbar__popover--end" role="group" aria-label="工作区布局" hidden={open !== 'layout'}>
            <div className="toolbar__popover-title">工作区布局</div>
            <button
              type="button"
              className="toolbar__option"
              aria-pressed={paneCount <= 1}
              disabled={!legacyUsable}
              title="其余窗格收起，文档与草稿都保留"
              onClick={() => { close('layout'); dispatch({ type: 'SET_LAYOUT', layout: 'single' }); }}
            >单视图</button>
            <button
              type="button"
              className="toolbar__option"
              aria-pressed={paneCount === 2 && legacyUsable}
              disabled={!legacyUsable || paneCount > 1}
              onClick={() => { close('layout'); dispatch({ type: 'SET_LAYOUT', layout: 'vertical' }); }}
            >左右分屏</button>
            {!legacyUsable && <p className="toolbar__detail">当前是多窗格布局。用各窗格标题栏的控件分屏或收起。</p>}
            {advanced && <p className="toolbar__warning">{advancedTitle}</p>}
            <div className="toolbar__popover-title toolbar__popover-title--section">命名布局方案</div>
            <p className="toolbar__detail">只保存窗格排列与分隔比例，不保存文档、草稿、项目路径或密钥。</p>
            <button type="button" className="toolbar__option" onClick={saveCurrentLayoutPreset}>保存当前布局方案…</button>
            {layoutPresets.length === 0
              ? <p className="toolbar__detail">尚未保存布局方案</p>
              : layoutPresets.map((preset) => (
                <div className="toolbar__preset-row" key={preset.name}>
                  <button type="button" className="toolbar__option" title={`应用布局方案：${preset.name}`}
                    onClick={() => applySavedLayoutPreset(preset)}>应用：{preset.name}</button>
                  <button type="button" className="toolbar__preset-delete" aria-label={`删除布局方案 ${preset.name}`}
                    title="删除布局方案" onClick={() => removeSavedLayoutPreset(preset.name)}>删除</button>
                </div>
              ))}
            {dormant.length > 0 && <>
              <div className="toolbar__popover-title toolbar__popover-title--section">收起的窗格</div>
              {dormant.map((groupId) => (
                <button
                  key={groupId}
                  type="button"
                  className="toolbar__option"
                  title={`恢复窗格：${dormantTitle(groupId)}（文档和草稿保留）`}
                  onClick={() => { close('layout'); restoreGroup(groupId); }}
                >恢复窗格：{dormantTitle(groupId)}</button>
              ))}
            </>}
          </div>
        </div>
        <button
          type="button"
          className="toolbar__icon"
          aria-label="辅助面板"
          title={state.auxCollapsed ? '打开辅助面板' : '收起辅助面板'}
          aria-pressed={!state.auxCollapsed}
          onClick={() => dispatch({ type: 'TOGGLE_AUX' })}
        >
          <ToolbarIcon name="panel" />
        </button>
      </div>
    </header>
  );
}
