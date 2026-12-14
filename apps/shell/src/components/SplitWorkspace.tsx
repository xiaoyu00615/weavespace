import { useCallback, useEffect, useId, useRef } from 'react';
import {usePaneTools} from './usePaneTools';
import {nodeContainsGroup} from '../state/pane-presentation.ts';
import './pane-presentation.css';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
import { useWorkspace } from '../state/WorkspaceContext';
import { planSplitLayout } from '../state/layout-operations';
import {
  MAX_UI_SPLIT_RATIO,
  MIN_UI_SPLIT_RATIO,
  clampUiSplitRatio,
  listPanes,
  type LayoutNode,
  type LayoutOrientation,
  type SplitNode,
} from '../state/layout-tree';
import type { ViewMode } from '../state/types';
import { EditorPane, PreviewPane } from './DocumentViews';
import { GroupTabStrip } from './GroupTabStrip';
import {useMixedPane} from '../resource-views/ResourcePaneContext';
import {ResourcePaneView} from '../resource-views/ResourcePaneView';
import {hasSelectedPaneResource} from '../resource-views/workspace-resource-state.ts';
import { useGroupTabDrag } from './useGroupTabDrag';

const MODES: ReadonlyArray<{ key: ViewMode; label: string }> = [
  { key: 'editor', label: '源码' },
  { key: 'preview', label: '预览' },
];

import {PaneGlyph} from './PaneGlyph';

/** 键盘微调步长（与拖动同一套 25%~75% 区间）。 */
const KEY_STEP = 0.02;

/**
 * 一个窗格 = 一个视图组。
 *
 * 数据链路是**唯一**的一条（C 项）：
 * `groupId → viewGroups[groupId] → activeViewInstanceId → viewInstances → tabs`。
 * 刻意不读 `state.panes.primary/secondary`：那是旧版两个固定槽的投影，在第三、
 * 第四个窗格里根本没有对应值，读了就会"窗格明明有文档、界面却是空的"。
 *
 * 同一份文档出现在多个窗格时，这里读到的仍然是**同一条** `DocTab`——缓冲、会话、
 * revision、dirty 只有一份，窗格只决定"用哪个 Host View 显示它"。
 */
function GroupPane({ groupId, order }: { groupId: string; order: readonly string[] }) {
  const { state, dispatch, getState } = useWorkspace();
  const actions = useDocumentActions();

  const {toolsOpen,setToolsOpen,toolsRef,toolsTrigger,toolsId,closeTools}=usePaneTools();

  const group = state.viewGroups[groupId] ?? null;
  const {subject}=useMixedPane(groupId);
  const resourceSelected=hasSelectedPaneResource(state,groupId);
  const activeInstanceId = resourceSelected?null:group?.activeViewInstanceId ?? null;
  const instance = activeInstanceId === null ? null : (state.viewInstances[activeInstanceId] ?? null);
  const docId = instance?.docId ?? null;
  const tab = docId === null ? null : (state.tabs.find((item) => item.docId === docId) ?? null);
  const mode: ViewMode = group?.mode ?? 'editor';
  const focused = state.focusedGroupId === groupId;
  /** Live 下实例还没绑上 Host View：内容可以立刻显示，但编辑/保存暂时发不出去。 */
  const pending = instance !== null && instance.hostViewId === null && tab?.mode === 'live';
  const index = order.indexOf(groupId);
  const label = index < 0 ? '窗格' : `窗格 ${index + 1}`;

  const focus = useCallback(() => {
    if (getState().focusedGroupId === groupId) return;
    dispatch({ type: 'FOCUS_GROUP', groupId });
  }, [dispatch, getState, groupId]);

  /**
   * 分屏：结构由 reducer 原子完成（树 + 新组 + 新实例），Host View 由生产动作补绑。
   *
   * 两件事必须分开：reducer 只能建 pending 实例（它不允许伪造绑定），真正的
   * 第二个 Host View 必须走 `openInGroup`——那条路上有单飞、归属核验与释放留痕。
   * 少了第二步，"界面看着两份、Host 里只有一个 View"，一编辑就会拿旧凭据失败。
   */
  const split = useCallback(
    (orientation: LayoutOrientation) => {
      const plan = planSplitLayout(state, { groupId, orientation });
      if (!plan.ok) {
        dispatch({
          type: 'NOTICE',
          message:
            plan.code === 'pane-limit-exceeded'
              ? '窗格数量已达上限'
              : '当前窗格不支持再分屏（目标不在可见布局里）',
        });
        return;
      }
      dispatch(plan.action);
      if (docId !== null) void actions.bindDocToGroup(docId, plan.action.newGroupId);
    },
    [actions, dispatch, docId, groupId, state],
  );

  const layoutActions = [
    { kind: 'right', label: '向右分屏', run: () => split('horizontal') },
    { kind: 'down', label: '向下分屏', run: () => split('vertical') },
    { kind: 'collapse', label: '收起窗格', run: () => dispatch({ type: 'COLLAPSE_GROUP', groupId }) },
    ...(order.length>1?[{kind:state.maximizedGroupId===groupId?'restore' as const:'maximize' as const,label:state.maximizedGroupId===groupId?'恢复多窗口':'临时最大化',run:()=>dispatch({type:'TOGGLE_PANE_MAXIMIZED',groupId})}]:[]),
  ] as const;

  return (
    <section
      className={focused ? 'pane pane--active' : 'pane'}
      aria-label={label}
      data-group-id={groupId}
      onPointerDown={focus}
      onFocus={focus}
    >
      <header className="pane__header">
        <button
          type="button"
          className="pane__title"
          onClick={focus}
          aria-label={`聚焦${label}`}
          aria-current={focused ? 'true' : undefined}
          title={subject?.kind==='readonly-resource'?subject.reference.path:tab?.path ?? '空窗格'}
        >
          <span aria-hidden="true">{index < 0 ? '–' : String(index + 1).padStart(2, '0')}</span>
          <span className="pane__current-label" aria-hidden="true">当前</span>
        </button>
        <GroupTabStrip groupId={groupId} />
        {tab === null && !resourceSelected && <span className="pane__empty-rail" aria-hidden="true" />}
        <div className="pane__modes" role="group" aria-label="视图模式">
          {(resourceSelected?[]:MODES).map((item) => (
            <button
              key={item.key}
              type="button"
              className="pane__mode"
              aria-pressed={mode === item.key}
              onClick={() => dispatch({ type: 'SET_GROUP_MODE', groupId, mode: item.key })}
            >{item.label}</button>
          ))}
        </div>
        <div className="pane__layout" role="group" aria-label="窗格布局">
          {layoutActions.map((item) => (
            <button
              key={item.kind}
              type="button"
              className="pane__action"
              aria-label={item.label}
              title={item.label}
              onClick={item.run}
            ><PaneGlyph kind={item.kind} /></button>
          ))}
        </div>
        <div className="pane__tools" ref={toolsRef} onKeyDown={(event) => {
          if (event.key !== 'Escape' || !toolsOpen) return;
          event.preventDefault();
          closeTools();
        }}>
          <button
            ref={toolsTrigger}
            type="button"
            className="pane__action pane__tools-trigger"
            aria-label="窗格工具"
            title="窗格工具"
            aria-expanded={toolsOpen}
            aria-controls={toolsId}
            onClick={() => setToolsOpen((value) => !value)}
          ><PaneGlyph kind="more" /></button>
          {toolsOpen && (
            <div className="pane__tools-popup" id={toolsId} role="group" aria-label="窗格工具">
              <div className="pane__tools-modes" role="group" aria-label="视图模式">
                {(resourceSelected?[]:MODES).map((item) => (
                  <button
                    type="button"
                    className="pane__tool-option"
                    key={item.key}
                    aria-pressed={mode === item.key}
                    onClick={() => {
                      closeTools();
                      dispatch({ type: 'SET_GROUP_MODE', groupId, mode: item.key });
                    }}
                  >{item.label}</button>
                ))}
              </div>
              {layoutActions.map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  className="pane__tool-option"
                  onClick={() => { closeTools(); item.run(); }}
                ><PaneGlyph kind={item.kind} />{item.label}</button>
              ))}
            </div>
          )}
        </div>
      </header>
      {pending && (
        <p className="pane__binding" role="status">
          正在为这一格绑定视图…
        </p>
      )}
      <div className="pane__body">
        {resourceSelected ? (subject?.kind==='readonly-resource'?<ResourcePaneView id={subject.viewInstanceId} reference={subject.reference}/>:<p role="alert">只读资源已失效</p>) : tab !== null && instance !== null ? (
          mode === 'editor' ? (
            <EditorPane docId={tab.docId} viewInstanceId={instance.viewInstanceId} />
          ) : (
            <PreviewPane docId={tab.docId} viewInstanceId={instance.viewInstanceId} />
          )
        ) : (
          <div className="pane__empty" data-tab-drop-group={groupId}>
            <div className="pane__empty-card">
              <span className="pane__empty-icon"><PaneGlyph kind="empty" /></span>
              <p className="pane__empty-title">空窗格</p>
              <p className="pane__hint">拖入其他窗格的标签，或从左侧文件树打开文档。</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * 一个分屏节点 = 两个子节点 + 一条分隔条。
 *
 * 关键约束（B1 / F）：比例永远以**这个容器自己的尺寸**为基准。旧实现拿整个工作区
 * 的 `getBoundingClientRect()` 算比例，嵌套之后内层拖动会按外层宽度换算，
 * 于是"拖一点点，格子跳一大截"。这里每个 `SplitContainer` 各自持有一个 ref。
 */
function SplitContainer({ node, order }: { node: SplitNode; order: readonly string[] }) {
  const { state,dispatch } = useWorkspace();
  const maximized=state.maximizedGroupId??null;
  const firstHidden=!!maximized&&!nodeContainsGroup(node.children[0],maximized);
  const secondHidden=!!maximized&&!nodeContainsGroup(node.children[1],maximized);
  const containerRef = useRef<HTMLDivElement>(null);
  const primarySlotId = useId();
  /** 拖动中注册的清理函数：组件卸载时必须能解掉监听（F）。 */
  const stopRef = useRef<(() => void) | null>(null);

  /**
   * 拖动监听的收尾。
   *
   * 依赖是 `node.nodeId` 而不是 `[]`（FIX-02）：结构变化可能让这个位置上的
   * `SplitContainer` **实例被复用**成另一个分屏节点（例如收起根节点的第一个分支，
   * 内层 split 提升到根位置）。此时组件不卸载、`onPointerDown` 不会重跑，但
   * `stopRef` 里那把监听还锁着**旧**的 `splitNodeId`——它会继续往一个已经不存在的
   * 节点上派发比例，直到 pointerup 才释放。身份一变就先解绑。
   */
  useEffect(
    () => () => {
      stopRef.current?.();
      stopRef.current = null;
    },
    [node.nodeId],
  );

  const horizontal = node.orientation === 'horizontal';
  const percent = node.ratio * 100;

  const resizeTo = useCallback(
    (next: number) => {
      dispatch({ type: 'RESIZE_SPLIT', splitNodeId: node.nodeId, ratio: clampUiSplitRatio(next) });
    },
    [dispatch, node.nodeId],
  );

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (container === null || !event.isPrimary || event.button !== 0 || stopRef.current) return;
      const rect = container.getBoundingClientRect();
      const span = horizontal ? rect.width : rect.height;
      // 零尺寸容器（首帧、窗口最小化、被 display:none 隐藏）：算不出合法比例，直接不进入拖动
      if (span < 1) return;
      event.preventDefault();
      /*
       * `preventDefault` 会连带阻止"按下即聚焦"，于是鼠标拖完再按方向键时焦点还在
       * 旧元素上，键盘微调失灵（真实浏览器验证 E11 发现的问题）。分隔条是
       * `tabIndex=0` 的独立控件，按下时必须自己拿到焦点。
       */
      event.currentTarget.focus();
      // The hit area straddles the visible line. Measure from the grab point
      // so starting near either edge does not jump to a different ratio.
      const start = horizontal ? event.clientX : event.clientY;
      const pointerId = event.pointerId;
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const coordinate = horizontal ? ev.clientX : ev.clientY;
        resizeTo(node.ratio + (coordinate - start) / span);
      };
      const stop = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        window.removeEventListener('blur', stop);
        stopRef.current = null;
      };
      const end = (ev: PointerEvent) => {
        if (ev.pointerId === pointerId) stop();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('blur', stop);
      stopRef.current = stop;
    },
    [horizontal, node.ratio, resizeTo],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        resizeTo(event.key === 'Home' ? MIN_UI_SPLIT_RATIO : MAX_UI_SPLIT_RATIO);
        return;
      }
      const toward = horizontal
        ? event.key === 'ArrowRight'
          ? 1
          : event.key === 'ArrowLeft'
            ? -1
            : 0
        : event.key === 'ArrowDown'
          ? 1
          : event.key === 'ArrowUp'
            ? -1
            : 0;
      if (toward === 0) return;
      event.preventDefault();
      resizeTo(node.ratio + toward * KEY_STEP);
    },
    [horizontal, node.ratio, resizeTo],
  );

  return (
    <div className="ws-split" ref={containerRef} data-orientation={node.orientation} data-presentation={maximized?'maximized':undefined}>
      <div
        id={primarySlotId}
        className="ws-split__slot ws-split__slot--first"
        hidden={firstHidden} style={{ flexBasis: maximized?'100%':`${percent}%` }}
      >
        <WorkspaceLayoutNode node={node.children[0]} order={order} />
      </div>
      <div
        className={horizontal ? 'splitter splitter--vertical' : 'splitter splitter--horizontal'}
        role="separator" hidden={!!maximized}
        style={horizontal ? { left: `${percent}%` } : { top: `${percent}%` }}
        aria-controls={primarySlotId}
        // 分隔条自身的朝向：左右并排时它是竖的，上下堆叠时它是横的
        aria-orientation={horizontal ? 'vertical' : 'horizontal'}
        aria-valuemin={MIN_UI_SPLIT_RATIO * 100}
        aria-valuemax={MAX_UI_SPLIT_RATIO * 100}
        aria-valuenow={Math.round(percent)}
        aria-label={horizontal ? '调整左右比例' : '调整上下比例'}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      >
        <span className="splitter__grip" aria-hidden="true" />
      </div>
      <div className="ws-split__slot ws-split__slot--second" hidden={secondHidden}>
        <WorkspaceLayoutNode node={node.children[1]} order={order} />
      </div>
    </div>
  );
}

/**
 * 递归渲染：`PaneNode → GroupPane`，`SplitNode → SplitContainer`。
 *
 * 没有"两格模板"：三层、四层、左列上下再右列左右，都是同一条递归路径的结果。
 * 身份来自结构本身：`nodeId` 决定"这是哪个分屏节点"，`groupId` 决定"这一格显示
 * 哪一组内容"，`viewInstanceId` 决定"用哪个 Host View"。**没有任何数组下标参与
 * 身份判定**——不存在"第 0 个/第 1 个格子"这种概念。
 *
 * `key` 必须是 `nodeId`（FIX-02）：这是 React 能区分"同一个节点换了位置"与
 * "这个位置换了个节点"的唯一依据。少了它，React 只能按位置猜——于是"收起左边
 * 那一格、右格提升"会让右格顶替左格的组件实例，把光标、选区这类只存在于组件里的
 * 状态错带到另一份文档上。
 *
 * 一处必须说清的真实代价：分割某一格会让这一格的子树挂到新的 `.ws-split__slot`
 * 之下，父链变了，React 只能重挂载它。编辑器因此重建（内容来自 `DocTab` 缓冲，
 * 一个字不丢；光标位置会回到开头）。要彻底避免重挂载，得把所有可见组平铺渲染、
 * 用 CSS 摆位置，那属于 B4-R4 独立标签组的工作范围，本轮不做——本轮不为了
 * 一个光标位置去改写已冻结的结构。
 */
function WorkspaceLayoutNode({ node, order }: { node: LayoutNode; order: readonly string[] }) {
  return node.type === 'pane' ? (
    <GroupPane key={node.nodeId} groupId={node.groupId} order={order} />
  ) : (
    <SplitContainer key={node.nodeId} node={node} order={order} />
  );
}

/** 主工作区：完全由 `layoutTree` 决定结构，窗格内容完全由视图组决定。 */
export function SplitWorkspace() {
  const { state, getState } = useWorkspace();
  const { moveGroupTab } = useDocumentActions();
  const { handlers, announcement } = useGroupTabDrag(getState, moveGroupTab);
  const order = listPanes(state.layoutTree).map((pane) => pane.groupId);
  return (
    <div className="workspace" data-panes={order.length} {...handlers}>
      <span className="gtabs__announcement" role="status" aria-atomic="true">{announcement}</span>
      <WorkspaceLayoutNode node={state.layoutTree.root} order={order} />
    </div>
  );
}
