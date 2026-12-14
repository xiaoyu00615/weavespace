import { DEFAULT_EXPANDED } from '../data/demo-project.ts';
import {hasSelectedPaneResource,hasCurrentResourceAnchor,withPaneResources} from '../resource-views/workspace-resource-state.ts';
import {withPanePresentation} from './pane-presentation.ts';
import {applyResourceComparison} from '../resource-views/compare-commit.ts';
import {applyResourceLayoutRestore} from '../resource-views/resource-layout-commit.ts';
import {
  applyPage,
  beginLevel,
  emptyLevels,
  failLevel,
  invalidateLevel,
  materializeTree,
  resetLevels,
  type TreeLevels,
} from '../components/tree-model.ts';
import { TRASH_TERMINAL_STATES } from './types.ts';
import type {
  DocTab,
  LayoutMode,
  PaneId,
  ResourceNodeState,
  ViewMode,
  WorkspaceAction,
  WorkspaceState,
  WorkspaceUiSnapshot,
} from './types.ts';
import {
  MAX_LAYOUT_PANES,
  V1_MAX_SPLIT_RATIO,
  V1_MIN_SPLIT_RATIO,
  clampUiSplitRatio,
  createLayoutTree,
  findPaneByGroup,
  layoutPaneCount,
  layoutTreeFromV1,
  listPanes,
  mergePane,
  setSplitRatio,
  splitPane,
  parseLayoutTree,
  type LayoutTree,
} from './layout-tree.ts';
import {
  LEGACY_LAYOUT_IDS,
  activateInstance,
  activeDocIdInGroup,
  activeInstanceIdInGroup,
  clearAllGroups,
  createInitialViewGroups,
  ensureGroups,
  groupOf,
  legacyGroupIdOf,
  linkInstance,
  projectPanes,
  removeInstance,
  setActiveInstance,
  setGroupMode,
  visibleGroupIds,
} from './workspace-view-groups.ts';
import { applyGroupTabMove } from './group-tab-move.ts';
import { legacyExpressible } from './layout-operations.ts';
import {
  allocateViewInstanceId,
  assignGroup,
  bindHostView,
  hostViewIdForDoc,
  hostViewIdTaken,
  instanceFor,
  instanceOf,
  instancesOfDoc,
  registerInstance,
  removeInstance as removeViewInstance,
  ungroupedInstanceOfDoc,
  viewInstanceIdOf,
  type ViewInstances,
} from './workspace-view-instances.ts';

const MIN_RATIO = 25;
const MAX_RATIO = 75;

/**
 * `retiredViewIds` 的上界。
 *
 * 只用于"这个 viewId 已经关过了"的判定，越老的记录价值越低；一个进程内关闭的
 * 视图数量远小于这个量级，留 128 条足够覆盖"关掉再重开"的全部窗口，
 * 又不会让状态无限增长。
 */
const MAX_RETIRED_VIEW_IDS = 128;

const PRIMARY_GROUP = LEGACY_LAYOUT_IDS.primaryGroupId;
const SECONDARY_GROUP = LEGACY_LAYOUT_IDS.secondaryGroupId;

/**
 * 初始布局：单 Pane。
 *
 * 由模型构造（而不是手写字面量）以保证"初始状态天然合法"这件事只有一处定义；
 * 保留身份被模型拒绝说明本文件与 `layout-tree` 的契约已经断裂，此时**启动即失败**
 * 好过带着一棵非法布局树跑起来。
 */
const INITIAL_LAYOUT_TREE: LayoutTree = (() => {
  const created = createLayoutTree({
    nodeId: LEGACY_LAYOUT_IDS.primaryNodeId,
    groupId: LEGACY_LAYOUT_IDS.primaryGroupId,
  });
  if (!created.ok) throw new Error(`初始布局树不合法：${created.error}（${created.detail}）`);
  return created.value;
})();

/**
 * 初始视图组：primary（源码）+ secondary（预览）。
 *
 * secondary 初始是**休眠组**（`LayoutTree` 只有 primary 的 Pane）：它现在存在，
 * 只是不可见、拿不到焦点，等"打开分屏"时才进入布局。
 */
const INITIAL_VIEW_GROUPS = createInitialViewGroups();

export const INITIAL_STATE: WorkspaceState = {
  navCollapsed: false,
  navKey: 'projects',
  treeCollapsed: false,
  expanded: { ...DEFAULT_EXPANDED },
  selectedPath: null,
  tabs: [],
  viewInstances: {},
  docLifecycle: {},
  docLifecycleSerial: 0,
  retiredViewIds: [],
  orphanViews: [],
  panes: {
    primary: { docId: null, mode: 'editor' },
    secondary: { docId: null, mode: 'preview' },
  },
  focusedPane: 'primary',
  viewGroups: INITIAL_VIEW_GROUPS,
  focusedGroupId: PRIMARY_GROUP,
  layoutTree: INITIAL_LAYOUT_TREE,
  layout: 'single',
  splitRatio: 50,
  auxCollapsed: true,
  auxTab: 'ai',
  notice: '演示数据：不读取、不写入本机文件',
  mode: 'demo',
  resources: [],
  loadingResources: false,
  workspaceMode: 'legacy',
  workspaceKey: null,
  projects: [],
  activeProjectId: null,
  resourcesByProject: {},
  treeByProject: {},
  expandedByProject: {},
  selectedByProject: {},
  loadingByProject: {},
  showHidden: false,
  trashByProject: {},
};

/**
 * 在 `opId` 集合里增删一项（UX-02C-03-P2-02-R1）。
 *
 * 返回 `null` 表示"本来就是这个状态"：reducer 因此可以返回同一个 `state`，
 * 既省掉一次重渲染，也让"重复派发同一个标记"不会产生看不出区别的新对象。
 * 用数组而不是 `Set`：状态要保持可序列化与值相等（快照/测试都直接比）。
 */
function toggleId(ids: readonly string[], opId: string, present: boolean): readonly string[] | null {
  const has = ids.includes(opId);
  if (present === has) return null;
  return present ? [...ids, opId] : ids.filter((item) => item !== opId);
}

function clampRatio(value: number): number {
  if (Number.isNaN(value)) return 50;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, Math.round(value)));
}

/**
 * 用布局树反算旧投影（`layout` / `splitRatio`）。
 *
 * 方向是**单一**的：树是权威，投影是派生。所有改结构的 action 都必须经过这里，
 * 而不是各自手写 `layout: 'vertical'`——那正是两份状态开始漂移的起点。
 *
 * 单 Pane 时 `splitRatio` 保持原值：旧版在单视图下仍然记着"下次分屏用多少"，
 * 合并再分屏不能把用户拖过的偏好抹回 50。分屏时按 `ratio × 100` 取整，
 * 并收敛到旧字段的 25~75 域（该字段的合法范围由持久化契约定义）。
 */
function withLayoutProjection(state: WorkspaceState): WorkspaceState {
  const root = state.layoutTree.root;
  const layout: LayoutMode = root.type === 'pane' ? 'single' : 'vertical';
  const splitRatio =
    root.type === 'pane' ? state.splitRatio : clampRatio(Math.round(root.ratio * 100));
  if (layout === state.layout && splitRatio === state.splitRatio) return state;
  return { ...state, layout, splitRatio };
}

/** 旧版百分比 → 新模型 0~1 比例（用户拖动区间 0.25~0.75）。 */
function uiRatioPercent(percent: number): number {
  return clampUiSplitRatio(percent / 100);
}

/**
 * 把单 Pane 树扩成"左右两窗格"的兼容形状。
 *
 * 已经分屏时**结构不动**（不会嵌套第二层 split）：兼容投影只允许单层，
 * 重复点"分屏"必须幂等。返回 `null` 表示构造失败，调用方要整体放弃这次操作，
 * 不能留下"panes 说分屏、树还是单窗格"的半更新。
 */
function splitLegacyPane(tree: LayoutTree, ratio: number): LayoutTree | null {
  const root = tree.root;
  if (root.type === 'split') return tree;
  const result = splitPane(tree, {
    paneNodeId: root.nodeId,
    splitNodeId: LEGACY_LAYOUT_IDS.splitNodeId,
    newPaneNodeId: LEGACY_LAYOUT_IDS.secondaryNodeId,
    newGroupId: LEGACY_LAYOUT_IDS.secondaryGroupId,
    // 旧 'vertical' = 分隔条竖着 = 左右并排；新模型写作 horizontal
    orientation: 'horizontal',
    position: 'second',
    ratio,
  });
  return result.ok ? result.value : null;
}

/**
 * 用 V1 的界面局部（`layout` + `splitRatio`）重建布局树。
 *
 * 刻意走 `layoutTreeFromV1` 而不是手写映射：`'vertical'` → `horizontal` 与
 * `splitRatio / 100` 这两处最容易写错的语义只在模型里实现一次。
 *
 * `panes` 只用来满足 V1 的形状检查（转换要求两个槽存在），布局树不读取其中的
 * `tabIndex`——树不携带任何文档身份。
 *
 * 返回 `null` 表示这份记录不能当布局用（比例非法、layout 未知等）：调用方必须
 * **整体**不套用布局，而不是夹紧一个非法值假装它有效。
 */
function legacyTreeFromUi(ui: WorkspaceUiSnapshot): LayoutTree | null {
  /*
   * 比例先按 V1 的真实取值域单独判一次。
   *
   * `layoutTreeFromV1` 的**单视图**分支根本用不到 `splitRatio`，因此不会校验它；
   * 但这个值同时是"下次分屏用多少"的记录，一份 96 / 43.7 的快照不能因为"这次是
   * 单视图"就被悄悄收下。判在这里，两种 layout 的输入域才一致。
   */
  if (
    !Number.isInteger(ui.splitRatio) ||
    ui.splitRatio < V1_MIN_SPLIT_RATIO ||
    ui.splitRatio > V1_MAX_SPLIT_RATIO
  ) {
    return null;
  }

  const result = layoutTreeFromV1(
    {
      ui: { layout: ui.layout, splitRatio: ui.splitRatio },
      panes: { primary: {}, secondary: {} },
    },
    {
      primary: {
        nodeId: LEGACY_LAYOUT_IDS.primaryNodeId,
        groupId: LEGACY_LAYOUT_IDS.primaryGroupId,
      },
      secondary: {
        nodeId: LEGACY_LAYOUT_IDS.secondaryNodeId,
        groupId: LEGACY_LAYOUT_IDS.secondaryGroupId,
      },
      splitNodeId: LEGACY_LAYOUT_IDS.splitNodeId,
    },
  );
  return result.ok ? result.value : null;
}

/**
 * 用视图组反算旧 UI 的窗格投影（UI-F03-B2）。
 *
 * `panes` / `focusedPane` 从这以后是**派生值**：真相在 `viewGroups` 与
 * `focusedGroupId`。所有 action 都不许再直接写它们，否则投影与组状态立刻分叉
 * （"组里还有标签、窗格却空了"这类错误最难查）。
 *
 * 焦点收敛规则：**只有 `LayoutTree` 里真实存在的组能获得焦点**。这一条同时覆盖
 * "单视图时焦点必须 primary"（此时 secondary 是休眠组）与"休眠组不能被聚焦"。
 */
function withViewGroupProjection(state: WorkspaceState): WorkspaceState {
  const visible = visibleGroupIds(state.layoutTree);
  const focusedGroupId = visible.includes(state.focusedGroupId)
    ? state.focusedGroupId
    : (visible[0] ?? PRIMARY_GROUP);
  const panes = projectPanes(state.viewGroups, state.viewInstances);
  const focusedPane: PaneId =
    focusedGroupId === SECONDARY_GROUP ? 'secondary' : 'primary';

  const panesUnchanged =
    state.panes.primary.docId === panes.primary.docId &&
    state.panes.primary.mode === panes.primary.mode &&
    state.panes.secondary.docId === panes.secondary.docId &&
    state.panes.secondary.mode === panes.secondary.mode;
  if (panesUnchanged && focusedGroupId === state.focusedGroupId && focusedPane === state.focusedPane) {
    return state;
  }
  return { ...state, panes, focusedGroupId, focusedPane };
}

/**
 * 一次性重算全部派生字段（布局投影 + 窗格投影）。
 *
 * 每个会改结构或改组的 action 都必须走这里，而不是各写一半：两份投影之间没有
 * 先后依赖（字段互不重叠），但**漏掉任何一个**都会让状态自相矛盾。
 */
function withDerivedUi(state: WorkspaceState): WorkspaceState {
  return withLayoutProjection(withViewGroupProjection(state));
}

/**
 * 焦点落到某个组（`FOCUS_PANE` / `FOCUS_GROUP` 的共同实现）。
 *
 * 两条守卫：组必须存在、且必须在当前布局里可见。休眠组拿不到焦点——那会让下一次
 * 打开文档的归属落进一个用户看不见的窗格。
 */
function focusViewGroup(state: WorkspaceState, groupId: string): WorkspaceState {
  if (groupOf(state.viewGroups, groupId) === null) return state;
  if (!visibleGroupIds(state.layoutTree).includes(groupId)) return state;
  if (state.focusedGroupId === groupId) return state;
  return withDerivedUi({ ...state, focusedGroupId: groupId });
}

/* ------------------------------------------------------------------ */
/* 视图实例（UI-F03-B3）                                                */
/* ------------------------------------------------------------------ */

/**
 * 候选 Host View 能不能挂到这个实例上。
 *
 * 两条拒绝条件：
 *
 * 1. **已经被别的实例占用**：Live 下两个实例共用一个 Host View 就是"关一格死两格"；
 * 2. **已经退役**（`retiredViewIds`）：关闭过的 id 不允许再被任何入口重新挂上。
 *    没有这一条，兼容字段 `DocTab.viewId` 里一个残留的旧值就能把死掉的 View
 *    重新变成"看起来合法"的能力凭据，接下来那次 edit/save 必然失败，
 *    而失败原因会指向一个界面显示正常的视图。
 *
 * 都不能挂时返回 `null`：新实例先没有 viewId（由 `openInGroup` 真开一个），
 * 调用方必须在拿到 `null` 时按"待绑定"处理，不能当成绑定成功。
 */
function claimHostViewId(
  instances: ViewInstances,
  retired: readonly string[],
  candidate: string | null | undefined,
  exceptViewInstanceId?: string,
): string | null {
  if (typeof candidate !== 'string' || candidate === '') return null;
  if (retired.includes(candidate)) return null;
  return hostViewIdTaken(instances, candidate, exceptViewInstanceId) ? null : candidate;
}

/** 登记（或更新）一条文档记录：同 docId 只保留一条。 */
function upsertDoc(tabs: readonly DocTab[], tab: DocTab): DocTab[] {
  const index = tabs.findIndex((item) => item.docId === tab.docId);
  if (index < 0) return [...tabs, tab];
  return tabs.map((item) => (item.docId === tab.docId ? { ...item, ...tab } : item));
}

export interface InstanceTarget {
  docId: string;
  groupId: string;
  hostViewId: string | null;
  /** 期望的实例身份；缺省按 (组, 文档) 确定性生成。 */
  viewInstanceId?: string;
  activate: boolean;
  mode?: ViewMode;
}

/**
 * 让「(组, 文档)」成为该组的活动实例（或在 `activate: false` 时只挂进组）。
 *
 * 三种情形，顺序是有意的：
 *
 * 1. 该组已经有这一份文档的实例 → 只补空的 `hostViewId`，绝不重建（重建会让
 *    上一次的 Host View 变成孤儿）。
 * 2. 这份文档有**未分组**实例 → 收养它（恢复流程：先后台打开、再由窗格接管）。
 *    只收养未分组的；**绝不**从另一个组抢，那是"右侧把左侧的视图搬走"。
 * 3. 都没有 → 建一个新实例。Live 下两个组看同一份文档时，第二个实例的
 *    `hostViewId` 会是 `null`：真正的第二个 Host View 由 `openInGroup` 异步创建。
 *
 * 返回 `null` 表示这次操作必须整体放弃（调用方给的实例身份与已有记录冲突）。
 */
function withInstanceInGroup(
  state: WorkspaceState,
  target: InstanceTarget,
): WorkspaceState | null {
  let instances = state.viewInstances;
  const existing = instanceFor(instances, target.groupId, target.docId);
  let viewInstanceId = existing?.viewInstanceId ?? null;

  if (existing !== null) {
    if (existing.hostViewId === null) {
      instances = bindHostView(
        instances,
        existing.viewInstanceId,
        claimHostViewId(instances, state.retiredViewIds, target.hostViewId, existing.viewInstanceId),
      );
    }
  } else {
    const ungrouped = ungroupedInstanceOfDoc(instances, target.docId);
    if (ungrouped !== null) {
      viewInstanceId = ungrouped.viewInstanceId;
      instances = assignGroup(instances, ungrouped.viewInstanceId, target.groupId);
      if (ungrouped.hostViewId === null) {
        instances = bindHostView(
          instances,
          ungrouped.viewInstanceId,
          claimHostViewId(instances, state.retiredViewIds, target.hostViewId, ungrouped.viewInstanceId),
        );
      }
    } else {
      const requested = target.viewInstanceId ?? allocateViewInstanceId(instances, target.groupId, target.docId);
      const clash = instanceOf(instances, requested);
      if (clash !== null) return null;
      const registered = registerInstance(instances, {
        viewInstanceId: requested,
        docId: target.docId,
        groupId: target.groupId,
        hostViewId: claimHostViewId(instances, state.retiredViewIds, target.hostViewId),
      });
      instances = registered.instances;
      viewInstanceId = registered.instance.viewInstanceId;
    }
  }

  if (viewInstanceId === null) return null;
  const viewGroups = target.activate
    ? activateInstance(state.viewGroups, target.groupId, viewInstanceId, target.mode)
    : linkInstance(state.viewGroups, target.groupId, viewInstanceId);
  if (viewGroups === state.viewGroups && instances === state.viewInstances) return state;
  return withDerivedUi({ ...state, viewGroups, viewInstances: instances });
}

/**
 * 释放一批文档在**所有**组与实例表里的痕迹。
 *
 * `adoptDocId` 是旧版行为的保留：某个组因为这次释放一个实例都不剩时，让它的窗格
 * 指向"还开着的第一个文档"，而不是留一个空白窗格。收养按组逐个进行，因此不会出现
 * "右侧把左侧的视图搬过来"——那是另一条路径的事。
 *
 * `orphanReason`（R1）：这条路径**不关 Host View**（它是状态层的"忘记"，不是关闭
 * 事务）。所以当它遇到还挂着 Host View 的实例时，宁可把它们记成待清理，也不能
 * 假装"已经关掉了"——否则下次改名/移动会撞上一个没人认领的 View。
 * 传 `null` 表示调用方已经确认这些 View 不由本端负责（项目被移除：Host 在撤销
 * 项目时已经收掉该项目的视图）。
 */
function releaseDocs(
  state: WorkspaceState,
  docIds: readonly string[],
  adoptDocId: string | null,
  orphanReason: string | null,
): WorkspaceState {
  const doomed = new Set(docIds);
  if (doomed.size === 0) return state;

  let viewGroups = state.viewGroups;
  let viewInstances = state.viewInstances;
  let orphanViews = state.orphanViews;
  for (const docId of doomed) {
    for (const instance of instancesOfDoc(viewInstances, docId)) {
      if (orphanReason !== null && instance.hostViewId !== null) {
        const tab = state.tabs.find((item) => item.docId === docId);
        if (tab && tab.sessionId && !orphanViews.some((item) => item.hostViewId === instance.hostViewId)) {
          orphanViews = [
            ...orphanViews,
            {
              hostViewId: instance.hostViewId,
              sessionId: tab.sessionId,
              docId,
              mode: tab.mode,
              reason: orphanReason,
              errorCode: null,
            },
          ];
        }
      }
      viewInstances = removeViewInstance(viewInstances, instance.viewInstanceId);
      viewGroups = removeInstance(viewGroups, instance.viewInstanceId);
    }
  }

  let next = withDerivedUi({
    ...state,
    viewGroups,
    viewInstances,
    orphanViews,
    tabs: state.tabs.filter((tab) => !doomed.has(tab.docId)),
  });
  if (adoptDocId === null || doomed.has(adoptDocId)) return next;
  if (!next.tabs.some((tab) => tab.docId === adoptDocId)) return next;

  // 收养只发生在"因为这次释放而空掉"的组：可见组里没有活动实例的那些
  for (const groupId of visibleGroupIds(next.layoutTree)) {
    if (activeInstanceIdInGroup(next.viewGroups, groupId) !== null) continue;
    const adopted = withInstanceInGroup(next, {
      docId: adoptDocId,
      groupId,
      hostViewId: next.tabs.find((tab) => tab.docId === adoptDocId)?.viewId ?? null,
      activate: true,
    });
    if (adopted !== null) next = adopted;
  }
  return next;
}

/**
 * 关闭一个实例：只移除这一格；它若是该文档的最后一格，文档记录一并清理。
 *
 * 两个附带动作都必须有：
 * - **退役**它的 Host View（`retiredViewIds`）：关闭过的 id 不允许再被绑定；
 * - **摘掉**所有组里的引用（`removeInstance` 自带按组内顺序改选活动实例）。
 */
function closeInstanceIn(
  state: WorkspaceState,
  viewInstanceId: string,
  keepRecord = false,
): WorkspaceState {
  const instance = instanceOf(state.viewInstances, viewInstanceId);
  if (instance === null) return state;
  const viewInstances = removeViewInstance(state.viewInstances, viewInstanceId);
  const viewGroups = removeInstance(state.viewGroups, viewInstanceId);
  const retiredViewIds =
    instance.hostViewId !== null && !state.retiredViewIds.includes(instance.hostViewId)
      ? [...state.retiredViewIds, instance.hostViewId].slice(-MAX_RETIRED_VIEW_IDS)
      : state.retiredViewIds;
  const stillReferenced = instancesOfDoc(viewInstances, instance.docId).length > 0;
  /*
   * 关最后一格时默认连文档记录一起收掉（没有视图的记录只会变成幽灵标签）。
   * 但**关闭事务里**不能这么做：记录里可能还有用户的草稿，删除由事务自己在
   * 确认"没有中止、真的关完"之后单独派发 `REMOVE_DOC_RECORD`。
   */
  const tabs =
    stillReferenced || keepRecord
      ? state.tabs
      : state.tabs.filter((tab) => tab.docId !== instance.docId);
  return withDerivedUi({ ...state, viewGroups, viewInstances, retiredViewIds, tabs });
}

/** 进入 live 时自动展开一级目录，避免首屏全是收起状态。 */
function defaultExpandedFor(nodes: ResourceNodeState[]): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const node of nodes) {
    if (node.kind === 'folder') out[node.id] = true;
  }
  return out;
}

/**
 * UX-02B-TREE：层表是权威数据，`resources` / `resourcesByProject` 是**派生视图**。
 *
 * 保留派生视图是为了不打断既有链路（启动恢复按树查文件、页脚计数、既有测试断言）。
 * 除这个函数外，任何地方都不允许直接写这两棵树，否则两份状态会漂移。
 * 展开状态刻意不动：懒加载下"默认全部展开"会把每个一级目录都立即拉一遍，
 * 那等于把按需展开退化成一次性的层级扫描。
 */
function withTreeLevels(state: WorkspaceState, projectId: string, levels: TreeLevels): WorkspaceState {
  const treeByProject = { ...state.treeByProject, [projectId]: levels };
  const derived = materializeTree(levels);
  if (projectId === '') {
    return { ...state, treeByProject, resources: derived };
  }
  return {
    ...state,
    treeByProject,
    resourcesByProject: { ...state.resourcesByProject, [projectId]: derived },
  };
}

/**
 * 首次拿到某个项目的根层时，沿用既有"默认一级目录展开"的用户可见行为
 * （`SET_PROJECT_RESOURCES` 一直如此，PC-08 依赖它）。
 *
 * 与旧实现的差别：这里只写展开标记，**不**把整棵子树塞进内存；
 * 展开的子层由 `TreeBranch` 在渲染时按需加载（仍然是一层一层取）。
 * 刷新时 expandedByProject 已存在，不会被重新填满。
 */
function withInitialExpansion(state: WorkspaceState, projectId: string): WorkspaceState {
  const derived = materializeTree(state.treeByProject[projectId]);
  if (projectId === '') {
    if (Object.keys(state.expanded).length > 0) return state;
    return { ...state, expanded: defaultExpandedFor(derived) };
  }
  const previous = state.expandedByProject[projectId];
  if (previous && Object.keys(previous).length > 0) return state;
  return {
    ...state,
    expandedByProject: {
      ...state.expandedByProject,
      [projectId]: defaultExpandedFor(derived),
    },
  };
}

/* ------------------------------------------------------------------ */
/* 通用布局操作（UI-F03-B4-R3 / A 项）                                  */
/* ------------------------------------------------------------------ */

/**
 * 在某个窗格上再分割（A1）。
 *
 * 四步是有序的，任何一步不成立都**整体放弃**：
 * 定位 Pane → 查窗格上限 → 查新组身份是否真的新 → 交给冻结的 `splitPane`。
 * 中间任何一步"先做一半"都会留下"建了组但没有窗格"或"窗格指向空气"的状态，
 * 而那种状态在界面上看起来一切正常。
 */
function splitGroupIn(state: WorkspaceState, action: Extract<WorkspaceAction, { type: 'SPLIT_GROUP' }>): WorkspaceState {
  const target = findPaneByGroup(state.layoutTree, action.groupId);
  if (target === null) return state;
  if (layoutPaneCount(state.layoutTree) >= MAX_LAYOUT_PANES) return state;
  if (state.viewGroups[action.newGroupId] !== undefined) return state;

  const split = splitPane(state.layoutTree, {
    paneNodeId: target.nodeId,
    splitNodeId: action.newSplitNodeId,
    newPaneNodeId: action.newPaneNodeId,
    newGroupId: action.newGroupId,
    orientation: action.orientation,
    position: action.position,
    ...(action.ratio === undefined ? {} : { ratio: action.ratio }),
  });
  // 深度上限 / 身份重复 / 比例非法：模型拒绝即整体不动
  if (!split.ok) return state;

  /*
   * 新组的展示模式**继承源组**：用户把右格切成预览之后再从右格分屏，新格应该
   * 还是预览，而不是被悄悄复位成源码。
   */
  const source = state.viewGroups[action.groupId];
  const mode: ViewMode = source?.mode ?? 'editor';
  const viewGroups = setGroupMode(
    ensureGroups(state.viewGroups, [action.groupId, action.newGroupId]),
    action.newGroupId,
    mode,
  );
  let next: WorkspaceState = withDerivedUi({
    ...state,
    layoutTree: split.value,
    viewGroups,
  });

  /*
   * 新窗格默认展示源窗格当前文档（C 项）。这里只建一个 **pending** 实例：
   *
   * - 绝不把源组的 `hostViewId` 抄过来——两个 Live 实例共用一个 Host View 就是
   *   "关一格死两格"，而且第二次编辑会拿着同一份能力凭据发两次请求；
   * - 真正的第二个 Host View 由界面调用生产动作 `openInGroup` 去开（D 项）。
   *   先展示 pending、再异步绑定，用户看到的是"内容立刻在"，而不是空白等网络。
   */
  const anchorInstanceId = action.empty||hasSelectedPaneResource(state,action.groupId)?null:source?.activeViewInstanceId ?? null;
  const anchor = anchorInstanceId === null ? null : instanceOf(state.viewInstances, anchorInstanceId);
  if (anchor !== null) {
    const opened = withInstanceInGroup(next, {
      docId: anchor.docId,
      groupId: action.newGroupId,
      hostViewId: null,
      activate: true,
      mode,
    });
    if (opened !== null) next = opened;
  }
  return { ...next, notice: anchor===null?'已分屏：新窗格为空':'已分屏：新窗格显示源窗格的文档' };
}

/** 把休眠组放回布局（A4）：组身份、实例与模式一律复用，不重新打开任何文档。 */
function showGroupIn(state: WorkspaceState, action: Extract<WorkspaceAction, { type: 'SHOW_GROUP' }>): WorkspaceState {
  if (state.viewGroups[action.groupId] === undefined) return state;
  if (visibleGroupIds(state.layoutTree).includes(action.groupId)) return state;
  const target = findPaneByGroup(state.layoutTree, action.targetGroupId);
  if (target === null) return state;
  if (layoutPaneCount(state.layoutTree) >= MAX_LAYOUT_PANES) return state;

  const split = splitPane(state.layoutTree, {
    paneNodeId: target.nodeId,
    splitNodeId: action.newSplitNodeId,
    newPaneNodeId: action.newPaneNodeId,
    newGroupId: action.groupId,
    orientation: action.orientation,
    position: action.position,
    ...(action.ratio === undefined ? {} : { ratio: action.ratio }),
  });
  if (!split.ok) return state;

  // 只把 Pane 放回树：`viewGroups` 一个字都不动，实例表也不动
  return { ...withDerivedUi({ ...state, layoutTree: split.value }), notice: '已恢复窗格' };
}

/** 纯状态迁移（不含记录级投影，见文件末尾的 `workspaceReducer`）。 */
function reduceWorkspace(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  switch (action.type) {
    case 'TOGGLE_NAV':
      return { ...state, navCollapsed: !state.navCollapsed };

    case 'SET_NAV_KEY':
      return { ...state, navKey: action.key };

    case 'TOGGLE_TREE':
      return { ...state, treeCollapsed: !state.treeCollapsed };

    case 'TOGGLE_AUX':
      return { ...state, auxCollapsed: !state.auxCollapsed };

    case 'RESTORE_SIDE_DOCK_COLLAPSED':
      return state.auxCollapsed === action.collapsed ? state : { ...state, auxCollapsed: action.collapsed };

    case 'SET_AUX_TAB':
      return { ...state, auxTab: action.tab, auxCollapsed: false };

    case 'TOGGLE_NODE':
      return {
        ...state,
        expanded: { ...state.expanded, [action.path]: !state.expanded[action.path] },
      };

    case 'EXPAND_NODE':
      if (state.expanded[action.path] === true) return state;
      return { ...state, expanded: { ...state.expanded, [action.path]: true } };

    case 'EXPAND_PROJECT_NODE': {
      const current = state.expandedByProject[action.projectId] ?? {};
      if (current[action.path] === true) return state;
      return {
        ...state,
        expandedByProject: {
          ...state.expandedByProject,
          [action.projectId]: { ...current, [action.path]: true },
        },
      };
    }

    case 'SET_MODE': {
      if (action.mode === state.mode) return state;
      return withDerivedUi({
        ...state,
        mode: action.mode,
        // 切换模式等于换一个工作区：未保存内容不允许被静默丢弃，调用方需先拦截
        tabs: [],
        resources: [],
        selectedPath: null,
        expanded: action.mode === 'demo' ? { ...DEFAULT_EXPANDED } : {},
        // 项目维度状态同样属于"上一个工作区"
        projects: [],
        activeProjectId: null,
        resourcesByProject: {},
        treeByProject: {},
        expandedByProject: {},
        selectedByProject: {},
        loadingByProject: {},
        // 回收区缓存同样属于"上一个工作区"：旧项目的记录不得挂在新模式下面
        trashByProject: {},
        workspaceMode: 'legacy',
        // 工作区身份属于"上一个工作区"：切模式后必须重新从 Host 取得
        workspaceKey: null,
        /*
         * 视图组与实例：**保留组身份**、清空实例引用、模式复位到默认。
         *
         * 组身份属于布局结构（同一个 Pane 在下个模式里还要用它），不属于工作区；
         * 实例与文档属于旧工作区，必须整块清掉——否则新模式下会引用一批不存在的
         * 会话，更会把旧 Host View 的身份留在状态里。
         */
        viewGroups: clearAllGroups(state.viewGroups),
        viewInstances: {},
        notice:
          action.mode === 'live'
            ? '真实文件模式：读取本机测试项目（写入经 Core）'
            : '演示数据：不读取、不写入本机文件',
      });
    }

    case 'SET_RESOURCES':
      return {
        ...state,
        resources: action.nodes,
        expanded:
          Object.keys(state.expanded).length === 0
            ? defaultExpandedFor(action.nodes)
            : state.expanded,
      };

    case 'SET_LOADING_RESOURCES':
      return { ...state, loadingResources: action.loading };

    case 'OPEN_TAB': {
      const existing = state.tabs.find((tab) => tab.docId === action.tab.docId);
      const tabs = upsertDoc(state.tabs, action.tab);
      /*
       * 归属：**当前焦点组**（不是 primary、也不是"当前窗格"）。
       * 单视图时焦点组必然是 primary；分屏时可能是 secondary——把文档塞进另一组
       * 会让用户看着右边、文档却出现在左边。
       */
      const opened = withInstanceInGroup(
        { ...state, tabs },
        {
          docId: action.tab.docId,
          groupId: state.focusedGroupId,
          // 这次打开自己建的那个 Host View；已存在实例时它不会被覆盖
          hostViewId: action.tab.viewId,
          activate: true,
        },
      );
      if (opened === null) return state;
      return withDerivedUi({
        ...opened,
        selectedPath: action.tab.docId,
        notice: existing
          ? '已在标签中打开该文档'
          : `已打开（${action.tab.mode === 'live' ? '真实文件' : '演示'}）：${action.tab.title}`,
      });
    }

    /**
     * 后台登记（G2-R2）：文档出现，但当前窗格、焦点与选中项都不动。
     * 用于"请求发出后用户已经切走"的迟到响应——不能覆盖用户的新选择。
     *
     * B3：Host 已经为这次打开建了一个 View，**必须留一条记录**，否则那个 View
     * 就成了无人认领的孤儿（会永久拦住该项目的改名/移动）。因此这里登记一个
     * **未分组实例**：它属于这份文档、可以被关闭，但不属于任何组，也就不会被
     * 显示成某个组的活动视图。
     */
    case 'OPEN_TAB_BACKGROUND': {
      const known = state.tabs.some((tab) => tab.docId === action.tab.docId);
      const tabs = known ? state.tabs : [...state.tabs, action.tab];
      if (instancesOfDoc(state.viewInstances, action.tab.docId).length > 0) {
        return known ? state : { ...state, tabs };
      }
      const claimed = claimHostViewId(state.viewInstances, state.retiredViewIds, action.tab.viewId);
      const registered = registerInstance(state.viewInstances, {
        viewInstanceId: viewInstanceIdOf(null, action.tab.docId),
        docId: action.tab.docId,
        groupId: null,
        hostViewId: claimed,
      });
      return {
        ...state,
        tabs,
        viewInstances: registered.instances,
        notice: `已在后台打开：${action.tab.title}（未切换当前文档）`,
      };
    }

    /** 打开一个视图实例：登记文档 + 建实例 + 放进组（可选激活）。 */
    case 'OPEN_VIEW_INSTANCE': {
      const tabs = upsertDoc(state.tabs, action.tab);
      const opened = withInstanceInGroup(
        { ...state, tabs },
        {
          docId: action.tab.docId,
          groupId: action.groupId,
          hostViewId: action.hostViewId,
          viewInstanceId: action.viewInstanceId,
          activate: action.activate !== false,
        },
      );
      if (opened === null) return state;
      return { ...opened, selectedPath: action.tab.docId };
    }

    /**
     * 后台登记实例：记录下来，但**绝不改任何组的活动实例**。
     *
     * 目标组仍会被记录（用户当初就是往那一组打开的），只是不抢显示；
     * `groupId: null` 表示连组都不进。
     */
    case 'OPEN_VIEW_INSTANCE_BACKGROUND': {
      const known = state.tabs.some((tab) => tab.docId === action.tab.docId);
      const tabs = known ? state.tabs : [...state.tabs, action.tab];
      if (instanceFor(state.viewInstances, action.groupId, action.tab.docId) !== null) {
        return known ? state : { ...state, tabs };
      }
      const registered = registerInstance(state.viewInstances, {
        viewInstanceId: action.viewInstanceId,
        docId: action.tab.docId,
        groupId: action.groupId,
        hostViewId: claimHostViewId(state.viewInstances, state.retiredViewIds, action.hostViewId),
      });
      const viewGroups =
        action.groupId === null
          ? state.viewGroups
          : linkInstance(state.viewGroups, action.groupId, registered.instance.viewInstanceId);
      return withDerivedUi({
        ...state,
        tabs,
        viewInstances: registered.instances,
        viewGroups,
        notice: `已在后台打开：${action.tab.title}（未切换当前文档）`,
      });
    }

    /**
     * 只登记实例，不动文档记录。
     *
     * 同一份文档开第二格时用它：Host 会给新的 viewId，但缓冲 / 会话 / 版本仍然是
     * 那一条——把整条文档记录覆盖成响应快照，正是"第二个视图的旧响应覆盖第一个
     * 视图草稿"的入口。
     */
    case 'REGISTER_VIEW_INSTANCE': {
      if (!state.tabs.some((tab) => tab.docId === action.docId)) return state;
      /*
       * `groupId: null` 是**显式**的"未分组"，不是"没指定"：
       * 归属核验失败的第二个 Host View 会走这条路（记录在案但不进任何窗格）。
       */
      if (action.groupId === null) {
        if (instanceFor(state.viewInstances, null, action.docId) !== null) return state;
        const registered = registerInstance(state.viewInstances, {
          viewInstanceId: action.viewInstanceId,
          docId: action.docId,
          groupId: null,
          hostViewId: claimHostViewId(state.viewInstances, state.retiredViewIds, action.hostViewId),
        });
        if (registered.instances === state.viewInstances) return state;
        return withDerivedUi({ ...state, viewInstances: registered.instances });
      }
      const opened = withInstanceInGroup(state, {
        docId: action.docId,
        groupId: action.groupId,
        hostViewId: action.hostViewId,
        viewInstanceId: action.viewInstanceId,
        activate: action.activate !== false,
      });
      return opened ?? state;
    }

    case 'MOVE_GROUP_TAB': {
      const next = applyGroupTabMove(state, action);
      return next === state ? state : withDerivedUi(next);
    }

    case 'ACTIVATE_VIEW_INSTANCE': {
      const instance = instanceOf(state.viewInstances, action.viewInstanceId);
      if (instance === null || instance.groupId === null) return state;
      const viewGroups = activateInstance(state.viewGroups, instance.groupId, action.viewInstanceId);
      if (viewGroups === state.viewGroups) return state;
      return withDerivedUi({ ...state, viewGroups });
    }

    /**
     * 关闭一个实例。带 `expectedHostViewId` 时先核对身份：
     *
     * 关闭请求发出后那一格可能已经被替换（关闭 → 重开 → 同组同文档的新实例，
     * 连 `viewInstanceId` 都一样），此时旧响应回来若直接摘除，删掉的是**新**实例，
     * 而它对应的 Host View 还在——于是"界面没了、Host 还开着"。
     * 身份不一致时原样返回：什么也不做就是正确答案。
     */
    case 'CLOSE_VIEW_INSTANCE': {
      const instance = instanceOf(state.viewInstances, action.viewInstanceId);
      if (instance === null) return state;
      if (
        action.expectedHostViewId !== undefined &&
        (instance.hostViewId ?? null) !== (action.expectedHostViewId ?? null)
      ) {
        return state;
      }
      return closeInstanceIn(state, action.viewInstanceId, action.keepRecord === true);
    }

    /**
     * 把这个实例的 Host View 摘掉（实例回到 pending），**不**删除实例与文档记录。
     *
     * 用途：**Host View 已经确认释放，但 ViewInstance 必须保留**。两条路径：
     *
     * 1. 模式切换被中止：切换自己回收了视图（Host 侧确认关掉了），但用户的新输入
     *    让切换没能提交——此时实例不能继续指向那个已关闭的 View，否则下一次编辑/
     *    保存必定 `ERR_VIEW_NOT_BOUND`；
     * 2. 整份关闭被新输入打断（B4-R1）：Host 已经释放了那一格，但用户正在看的窗格
     *    不能变空（否则保存按钮随 `activeTab` 一起禁用）。
     *
     * 两条路径都靠 `ensureHostView` 在下一次需要时重新绑定一个**新** View。
     *
     * 退役表照旧记账：那个 viewId 确实已经关了，不许再被任何实例重新挂上。
     */
    case 'UNBIND_VIEW_INSTANCE': {
      const instance = instanceOf(state.viewInstances, action.viewInstanceId);
      if (instance === null) return state;
      if ((instance.hostViewId ?? null) !== action.expectedHostViewId) return state;
      const retiredViewIds = state.retiredViewIds.includes(action.expectedHostViewId)
        ? state.retiredViewIds
        : [...state.retiredViewIds, action.expectedHostViewId].slice(-MAX_RETIRED_VIEW_IDS);
      return withDerivedUi({
        ...state,
        viewInstances: bindHostView(state.viewInstances, action.viewInstanceId, null),
        retiredViewIds,
      });
    }

    /**
     * 只删文档记录。**兜底门禁**：它的名下还有实例时一律拒绝。
     *
     * 关闭整份文档的最后一步用它，这样"还活着的 Host View"不会因为一次状态层
     * 删除而变成没人认领的孤儿（裸 `CLOSE_TAB` 就会那样，见该 action 的注释）。
     */
    case 'REMOVE_DOC_RECORD': {
      if (!state.tabs.some((tab) => tab.docId === action.docId)) return state;
      if (instancesOfDoc(state.viewInstances, action.docId).length > 0) return state;
      return withDerivedUi({
        ...state,
        tabs: state.tabs.filter((tab) => tab.docId !== action.docId),
      });
    }

    case 'RECORD_ORPHAN_VIEW': {
      if (state.orphanViews.some((item) => item.hostViewId === action.orphan.hostViewId)) return state;
      return { ...state, orphanViews: [...state.orphanViews, action.orphan] };
    }

    case 'DISCARD_ORPHAN_VIEW': {
      if (!state.orphanViews.some((item) => item.hostViewId === action.hostViewId)) return state;
      return {
        ...state,
        orphanViews: state.orphanViews.filter((item) => item.hostViewId !== action.hostViewId),
      };
    }

    case 'TAB_PATCH':
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.docId === action.docId ? { ...tab, ...action.patch } : tab,
        ),
      };

    case 'ACTIVATE_TAB': {
      // 只允许激活真实存在的文档：让活动实例指向一个不存在的文档就是状态损坏
      const tab = state.tabs.find((item) => item.docId === action.docId);
      if (!tab) return state;
      const opened = withInstanceInGroup(state, {
        docId: action.docId,
        groupId: state.focusedGroupId,
        hostViewId: tab.viewId,
        activate: true,
      });
      return opened === null || opened === state ? state : opened;
    }

    case 'CLOSE_TAB': {
      if (!state.tabs.some((tab) => tab.docId === action.docId)) return state;
      const index = state.tabs.findIndex((tab) => tab.docId === action.docId);
      const remaining = state.tabs.filter((tab) => tab.docId !== action.docId);
      /*
       * 关闭标签 = 关闭这份文档在**所有**组里的实例（全局标签栏的语义）。
       * 组内活动实例被清掉时按组内顺序选替代项；若某个组因此一个实例都不剩，
       * 沿用旧版行为接管"还开着的第一个标签"，避免留下一个空白窗格。
       */
      /*
       * 裸 `CLOSE_TAB` 不关 Host View（它只是旧 UI 的状态层关闭）。因此这里必须
       * 把还挂着的 Host View 记成待清理，而不是让它们从记录里凭空消失。
       */
      const next = releaseDocs(
        state,
        [action.docId],
        remaining[index]?.docId ?? remaining[0]?.docId ?? null,
        'legacy-close-tab',
      );
      return { ...next, notice: '已关闭标签' };
    }

    case 'SAVE_RESULT':
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.docId === action.docId
            ? {
                ...tab,
                saving: false,
                dirty: action.dirty,
                lastStatus: action.status,
                errorCode: action.errorCode,
                documentState: action.documentState ?? tab.documentState,
                baseVersion: action.baseVersion ?? tab.baseVersion,
                revision: action.revision ?? tab.revision,
              }
            : tab,
        ),
        notice: action.notice,
      };

    case 'SET_PANE_MODE': {
      // 只改这一个组的模式；休眠组的模式照样可以改，下次分屏原样回来
      const viewGroups = setGroupMode(state.viewGroups, legacyGroupIdOf(action.pane), action.mode);
      if (viewGroups === state.viewGroups) return state;
      return withDerivedUi({ ...state, viewGroups });
    }

    case 'FOCUS_PANE':
      // 旧接口：窗格 → 组身份，再走同一条焦点规则
      return focusViewGroup(state, legacyGroupIdOf(action.pane));

    case 'FOCUS_GROUP':
      return focusViewGroup(state, action.groupId);

    case 'APPLY_LAYOUT_PRESET': {
      const parsed = parseLayoutTree(action.layoutTree);
      if (!parsed.ok) return state;
      const groupIds = visibleGroupIds(parsed.value);
      if (groupIds.length < 1 || groupIds.length > MAX_LAYOUT_PANES) return state;
      const viewGroups = ensureGroups(state.viewGroups, groupIds);
      return withDerivedUi({
        ...state,
        layoutTree: parsed.value,
        viewGroups,
        notice: '已应用布局方案；文档与草稿保留',
      });
    }

    case 'SET_LAYOUT': {
      /**
       * 旧接口只服务"V1 还能完整表达"的布局（A5 兼容桥）。
       *
       * 三格以上的嵌套布局下，"单视图 / 左右分屏"两个按钮没有唯一正确的含义，
       * 而它们的实现是按固定槽合并——那会删掉用户真正在看的某一格。这种情况必须
       * **明确拒绝**（界面同时把按钮禁用），而不是尽力而为地猜一下。
       */
      if (!legacyExpressible(state)) return state;

      /**
       * 单视图：用 `mergePane` 让父 split 塌陷，兄弟（primary）顶上来。
       *
       * secondary **组**保留：标签集合与模式原样不动，只是它的 Pane 从布局里消失，
       * 于是成为休眠组。旧版重新开分屏时右侧会回到原来的文档，用户不会因为
       * "切一下单视图"就丢掉之前那一路的工作。
       */
      if (action.layout === 'single') {
        /*
         * 合并"第二个窗格"，按**树的顺序**定位而不是按兼容组名。
         *
         * 旧版的双窗格恰好是 secondary，新界面分出来的那格却叫 `group:1`；
         * 死认 `SECONDARY_GROUP` 会让"单视图"按钮在新布局里点了没反应。
         * 无论叫什么都只合并第二格，第一格与它的身份原样保留。
         */
        const panes = listPanes(state.layoutTree);
        if (panes.length <= 1) {
          // 已经是单窗格：合并会被模型以 last-pane 拒绝（那不是错误），只收敛焦点与提示
          return withDerivedUi({
            ...state,
            focusedGroupId: panes[0]?.groupId ?? PRIMARY_GROUP,
            notice: '单视图',
          });
        }
        const merged = mergePane(state.layoutTree, { groupId: panes[1].groupId });
        // 合并被拒（树里没有这个视图组）：整体不动。绝不出现"投影说单视图、树还是分屏"
        if (!merged.ok) return state;
        return withDerivedUi({
          ...state,
          layoutTree: merged.value,
          focusedGroupId: panes[0].groupId,
          notice: '单视图',
        });
      }

      /*
       * 已经两格：结构不动（旧版幂等行为），只把焦点收敛到左格。
       * 这里不会走到嵌套布局——上面那条 `legacyExpressible` 守卫已经拒绝了它们。
       */
      if (state.layoutTree.root.type === 'split') {
        const left = listPanes(state.layoutTree)[0]?.groupId ?? PRIMARY_GROUP;
        return withDerivedUi({
          ...state,
          focusedGroupId: left,
          notice: '左右分屏：左侧源码 / 右侧预览',
        });
      }

      const tree = splitLegacyPane(state.layoutTree, uiRatioPercent(state.splitRatio));
      // 结构没构造出来就整体不动：宁可这次点击无效，也不留下半套状态
      if (tree === null) return state;

      /*
       * 分屏前把两个组都补齐，并沿用旧版的 anchor 行为：某一边还没有活动实例时，
       * 退到 primary 当前的文档、再退到第一个标签。**不重置模式**——用户上次把右侧
       * 切成源码视图，这次分屏应该还是源码（休眠组的意义就在这里）。
       *
       * 右侧实例的 `hostViewId` 由 `withInstanceInGroup` 去重：锚点文档已经在左侧
       * 有一个 Host View 时，右侧不会复制同一个 viewId（那是"关一格死两格"）。
       * 真正属于右侧的第二个 Host View 由 `DocumentActions` 在需要时异步创建。
       */
      const anchor =
        activeDocIdInGroup(state.viewGroups, state.viewInstances, PRIMARY_GROUP) ??
        state.tabs[0]?.docId ??
        null;
      const next = ensureGroups(state.viewGroups, [PRIMARY_GROUP, SECONDARY_GROUP]);
      let nextState: WorkspaceState = withDerivedUi({
        ...state,
        layoutTree: tree,
        viewGroups: next,
        focusedGroupId: PRIMARY_GROUP,
      });
      if (anchor !== null) {
        const anchorTab = state.tabs.find((tab) => tab.docId === anchor) ?? null;
        for (const groupId of [PRIMARY_GROUP, SECONDARY_GROUP]) {
          if (activeInstanceIdInGroup(nextState.viewGroups, groupId) !== null) continue;
          const opened = withInstanceInGroup(nextState, {
            docId: anchor,
            groupId,
            hostViewId: anchorTab?.viewId ?? null,
            activate: true,
          });
          if (opened !== null) nextState = opened;
        }
      }
      return withDerivedUi({ ...nextState, notice: '左右分屏：左侧源码 / 右侧预览' });
    }

    case 'SET_SPLIT_RATIO': {
      const root = state.layoutTree.root;
      // 多窗格布局下"整个工作区的比例"没有意义：旧接口安全拒绝，不猜用户指哪一层
      if (root.type === 'split' && !legacyExpressible(state)) return state;
      // 单视图：只更新旧版比例偏好，**不**凭空造一个 split
      if (root.type !== 'split') {
        const preference = clampRatio(action.ratio);
        return preference === state.splitRatio ? state : { ...state, splitRatio: preference };
      }
      // 只改根 split 的比例：`setSplitRatio` 只重建从根到目标的路径，
      // 两个子节点保持原引用，其他结构一动不动。
      const updated = setSplitRatio(state.layoutTree, {
        splitNodeId: root.nodeId,
        ratio: uiRatioPercent(action.ratio),
      });
      if (!updated.ok) return state;
      return withLayoutProjection({ ...state, layoutTree: updated.value });
    }

    /**
     * 在某个窗格上再分割（A1）。实现见 `splitGroupIn`。
     *
     * 新旧接口的分工在这里体现得最清楚：`SET_LAYOUT` 只能把单窗格变成**一种**
     * 固定双窗格，`SPLIT_GROUP` 则把"分割"这件事变成对任意节点的通用操作，
     * 因此二、三、四窗格都是同一条代码路径的结果。
     */
    case 'SPLIT_GROUP':
      return splitGroupIn(state, action);

    /**
     * 调整某个 split 的比例（A2 / F）。
     *
     * 目标精确到 `splitNodeId`，所以内层拖动不会改写外层比例；`ratio` 走界面
     * 拖动区间（0.25~0.75），不是模型的 0.1~0.9 结构区间。父子之间没有隐含联动：
     * `setSplitRatio` 只重建从根到目标的那条路径，兄弟子树保持原引用。
     */
    case 'RESIZE_SPLIT': {
      if (!Number.isFinite(action.ratio)) return state;
      const updated = setSplitRatio(state.layoutTree, {
        splitNodeId: action.splitNodeId,
        ratio: clampUiSplitRatio(action.ratio),
      });
      if (!updated.ok) return state;
      if (updated.value === state.layoutTree) return state;
      return withLayoutProjection({ ...state, layoutTree: updated.value });
    }

    /**
     * 收起窗格（A3）。
     *
     * **不是**关闭文档：只让这个 Pane 从树里消失、兄弟顶上它的位置，
     * `viewGroups` 与 `viewInstances` 一个字都不动——于是它变成休眠组（实例、
     * 活动实例、展示模式、草稿全在），恢复时原样回来，不需要重新打开任何文件。
     *
     * `last-pane` / `pane-not-found` 都不是错误，只是"这次不做"：状态原样返回。
     */
    case 'COLLAPSE_GROUP': {
      const merged = mergePane(state.layoutTree, { groupId: action.groupId });
      if (!merged.ok) return state;
      return {
        ...withDerivedUi({ ...state, layoutTree: merged.value }),
        notice: '已收起窗格（文档与草稿都保留）',
      };
    }

    /** 恢复休眠组（A4）。实现见 `showGroupIn`。 */
    case 'SHOW_GROUP':
      return showGroupIn(state, action);

    /** 只改一个组的展示模式：与"哪个文档在前面"是两件独立的事。 */
    case 'SET_GROUP_MODE': {
      const viewGroups = setGroupMode(state.viewGroups, action.groupId, action.mode);
      if (viewGroups === state.viewGroups) return state;
      return withDerivedUi({ ...state, viewGroups });
    }

    case 'EDIT_DOC':
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.docId === action.docId
            ? {
                ...tab,
                buffer: action.text,
                dirty: true,
                documentState:
                  tab.documentState === 'SAVING' ? 'SAVING' : tab.documentState === 'DEMO' ? 'DEMO' : 'EDITING_DIRTY',
              }
            : tab,
        ),
      };

    // ---- 多项目（G2-05）----
    /**
     * 工作区模式（legacy / multi，UX-02C-03-P2-02-R1.1）。
     *
     * 模式是工作区身份的一部分：切到另一个模式后，同一个 `projectId` 可能指向
     * 完全不同的东西（legacy 里根本没有项目这一层）。回收区缓存必须整块丢弃，
     * 否则 legacy 界面会显示 multi 时期的记录。
     */
    case 'SET_WORKSPACE_MODE':
      return state.workspaceMode === action.workspaceMode
        ? state
        : { ...state, workspaceMode: action.workspaceMode, trashByProject: {} };

    /**
     * 工作区身份（UX-02C-03-P2-02-R1）。
     *
     * 键变了就是**另一个工作区**：即使项目 id 相同，回收记录也属于各自的磁盘，
     * 因此必须整块丢弃再重新读取。保留旧桶会让"A 工作区的 a.md"显示在 B 下面，
     * 而用户没有任何线索能看出那是别人的记录。
     */
    case 'SET_WORKSPACE_KEY':
      return state.workspaceKey === action.workspaceKey
        ? state
        : { ...state, workspaceKey: action.workspaceKey, trashByProject: {} };

    /**
     * 只恢复界面局部（S11-C 阶段 A）。
     * 刻意不触碰 tabs / panes / 会话 / 项目表：这些必须由 Host 的真实结果重建。
     *
     * 布局这一块改由 `layoutTreeFromV1` 重建（UI-F03-B1）：旧记录里只有
     * `layout` + `splitRatio`，新树必须由它们**确定性**地长出来，而不是把旧字段
     * 直接抄进状态、让树另走一条路。
     */
    case 'HYDRATE_UI': {
      const { ui } = action;
      const base: WorkspaceState = {
        ...state,
        navCollapsed: ui.navCollapsed,
        navKey: ui.navKey,
        treeCollapsed: ui.treeCollapsed,
        auxCollapsed: ui.auxCollapsed,
        auxTab: ui.auxTab,
        expandedByProject: action.expandedByProject ?? state.expandedByProject,
      };

      const tree = legacyTreeFromUi(ui);
      /*
       * 转换失败（比例非法 / layout 未知）：**布局整块不套用**。
       *
       * 既不能夹紧非法比例假装有效（那等于替一份损坏的记录编造布局），也不能只改
       * 一半字段（旧字段说分屏、树还是单窗格）。这里保留当前这一对值，其余界面
       * 字段照常恢复——它们与布局无关，没必要跟着一起丢弃。
       */
      if (tree === null) return base;

      /*
       * 布局恢复的同时补齐"这棵树需要的组"：组已存在就**原样保留**（标签与模式
       * 一律不动），缺了才补一个空组。恢复布局不该清掉用户已经打开的标签。
       */
      const viewGroups = ensureGroups(state.viewGroups, visibleGroupIds(tree));
      const projected = withLayoutProjection({ ...base, layoutTree: tree, viewGroups });
      /*
       * 单视图的树里没有 ratio，投影只能保留"当前偏好"；恢复时要让**记录里的**比例
       * 成为新偏好，否则用户上次拖到的 55% 会在这次恢复后变回 50，下次分屏也不是
       * 他记着的宽度。分屏树不需要这一步：ratio 已经在树里，投影直接读它。
       */
      const restored =
        tree.root.type === 'pane' ? { ...projected, splitRatio: clampRatio(ui.splitRatio) } : projected;
      /*
       * 焦点：单视图只有 primary 可见，记录里的"焦点在副窗格"必须被收敛掉；
       * 分屏时按记录还原。`withDerivedUi` 随后再按可见组兜一次底。
       */
      return withDerivedUi({
        ...restored,
        focusedGroupId:
          restored.layout === 'single' ? PRIMARY_GROUP : legacyGroupIdOf(ui.focusedPane),
      });
    }

    /**
     * 旧接口：`primary` / `secondary` 是**旧 UI 的窗格名**，不是视图组身份。
     * 这里映射到保留组再走通用逻辑；文档不存在时仍然 fail-closed。
     */
    case 'SET_PANE_TAB': {
      const groupId = legacyGroupIdOf(action.pane);
      if (!action.docId) {
        const viewGroups = setActiveInstance(state.viewGroups, groupId, null);
        if (viewGroups === state.viewGroups) return state;
        return withDerivedUi({ ...state, viewGroups });
      }
      // 只允许指向真实存在的文档：恢复不能让窗格指向一个不存在的文档
      const tab = state.tabs.find((item) => item.docId === action.docId);
      if (!tab) return state;
      /*
       * 恢复的主要入口：把一个**已经打开**的文档放进某个窗格。
       *
       * 它的实例可能还不存在（V1 只记了"哪个窗格看哪个标签"）——那就建一个，
       * `hostViewId` 用这条文档记录上那个（恢复时刚打开、Host 认可的 View）。
       * 如果这份文档已经在本组有实例（恢复重跑），只补空值、不重建。
       */
      return (
        withInstanceInGroup(state, {
          docId: action.docId,
          groupId,
          hostViewId: tab.viewId,
          activate: true,
          mode: action.mode,
        }) ?? state
      );
    }

    case 'SET_PROJECTS': {
      const projects = action.projects;
      const stillThere = state.activeProjectId
        ? projects.some((project) => project.projectId === state.activeProjectId)
        : false;
      // 默认选中第一个 READY 项目；没有 READY 就保持为空（不伪造可用项目）
      const fallback = projects.find((project) => project.status === 'READY')?.projectId ?? null;
      return {
        ...state,
        projects,
        activeProjectId: stillThere ? state.activeProjectId : fallback,
      };
    }

    /**
     * 只改一个项目的显示名称（UX-02B-04A）。
     *
     * 刻意不复用 `SET_PROJECTS`：那会重算 `activeProjectId`，而重命名根本没改变
     * 项目集合，也不该让"当前项目"跳到别的项目上去。`treeByProject` 原样保留 ——
     * 名字是显示属性，不是层表键，重命名不该触发任何文件读取。
     */
    case 'PROJECT_RENAMED': {
      const index = state.projects.findIndex((project) => project.projectId === action.project.projectId);
      // 列表里没有这个项目（例如刚被移除）：忽略，不凭空插入一行
      if (index < 0) return state;
      const projects = state.projects.slice();
      projects[index] = action.project;
      return { ...state, projects };
    }

    case 'SET_ACTIVE_PROJECT':
      // 只切"当前项目"：不清空 tabs、不动其他项目的资源树/展开状态/草稿
      return state.activeProjectId === action.projectId
        ? state
        : { ...state, activeProjectId: action.projectId };

    /**
     * 项目已移除（UX-02B-04B）：从列表移除 + 清空该项目的树缓存。
     *
     * 只动这一个项目：其它项目的树、标签、草稿、选择状态保持原引用。
     * 清空层表是防止"迟到的目录响应"在移除之后用旧层表重新长出该项目行
     * （配合 `treeLoader.invalidateProject` 的在途作废形成双保险）。
     */
    case 'PROJECT_REMOVED': {
      const removed = action.projectId;
      const projects = state.projects.filter((project) => project.projectId !== removed);
      const drop = <T,>(record: Record<string, T>): Record<string, T> => {
        if (!(removed in record)) return record;
        const next = { ...record };
        delete next[removed];
        return next;
      };
      const fallback = projects.find((project) => project.status === 'READY')?.projectId ?? null;
      /**
       * 被移除项目的文档与实例必须一起收掉（R1-03 / B3）。
       *
       * 否则下一次自动保存会把"已不存在项目的标签"写进新摘要的记录里：下次启动
       * 逐个重开时必然失败，用户会看到一批打不开的标签。其它项目的文档、
       * 草稿与选中状态**原样保留**——这里只按 `projectId` 精确过滤。
       */
      const doomed = state.tabs.filter((tab) => tab.projectId === removed).map((tab) => tab.docId);
      const survivors = state.tabs.filter((tab) => tab.projectId !== removed);
      /*
       * 实例：被移除项目的每一格都要消失（不能留下指向已删文档的实例），
       * 并按组内顺序补替代项。旧版是"窗格指向还开着的第一个标签"，这里保留同样的
       * 兜底，但只作用于"因为这次移除一个实例都不剩"的组。
       */
      /*
       * 项目已从工作台移除：Host 在撤销项目时已经收掉该项目的视图，本端不再
       * 逐个关闭（也没有权限），因此这里不记待清理项——记了也永远清不掉。
       */
      const released = releaseDocs(state, doomed, survivors[0]?.docId ?? null, null);
      return {
        ...released,
        projects,
        activeProjectId:
          state.activeProjectId === removed ? fallback : state.activeProjectId,
        resourcesByProject: drop(state.resourcesByProject),
        treeByProject: drop(state.treeByProject),
        expandedByProject: drop(state.expandedByProject),
        selectedByProject: drop(state.selectedByProject),
        loadingByProject: drop(state.loadingByProject),
        // 项目已移出工作台：回收区入口不再存在，视图状态一并丢弃。
        // 磁盘上的记录与文件仍由 Host 保留（撤销不删除任何东西）。
        trashByProject: drop(state.trashByProject),
      };
    }

    case 'SET_PROJECT_RESOURCES': {
      const previous = state.expandedByProject[action.projectId];
      return {
        ...state,
        resourcesByProject: { ...state.resourcesByProject, [action.projectId]: action.nodes },
        expandedByProject: {
          ...state.expandedByProject,
          [action.projectId]:
            previous && Object.keys(previous).length > 0
              ? previous
              : defaultExpandedFor(action.nodes),
        },
      };
    }

    case 'SET_PROJECT_LOADING':
      return {
        ...state,
        loadingByProject: { ...state.loadingByProject, [action.projectId]: action.loading },
      };

    // ---- UX-02B-TREE 逐层文件树 ----
    case 'TREE_LEVEL_BEGIN': {
      const levels = state.treeByProject[action.projectId] ?? emptyLevels();
      return withTreeLevels(state, action.projectId, beginLevel(levels, action.dir, action.append));
    }

    case 'TREE_LEVEL_PAGE': {
      const levels = state.treeByProject[action.projectId] ?? emptyLevels();
      const merged = withTreeLevels(
        state,
        action.projectId,
        applyPage(levels, action.dir, {
          entries: action.entries,
          cursor: action.cursor,
          nextCursor: action.nextCursor,
          total: action.total,
          snapshot: action.snapshot ?? null,
          // 0 与"字段缺失"必须区别对待：缺失（旧版服务端）保留上一次已知值
          hiddenCount: action.hiddenCount,
          // 根层展示信息与资源锚：缺失时沿用上一次（续页不带不等于"没有了"）
          ...(action.projectMeta !== undefined ? { projectMeta: action.projectMeta } : {}),
          ...(action.projectAnchor !== undefined ? { projectAnchor: action.projectAnchor } : {}),
          ...(action.anchors !== undefined ? { anchors: action.anchors } : {}),
          ...(action.identitySupport !== undefined ? { identitySupport: action.identitySupport } : {}),
        }),
      );
      // 只在"首次拿到根层的第一页"时补默认展开；续页与刷新都不重置展开状态
      return action.dir === '' && action.cursor === null
        ? withInitialExpansion(merged, action.projectId)
        : merged;
    }

    case 'TREE_LEVEL_ERROR': {
      const levels = state.treeByProject[action.projectId] ?? emptyLevels();
      // 目录在本轮分页中变了：旧游标/旧快照/已加载的那一页都不能再当作完整结果，
      // 必须整层作废并显式提示"刷新"（R1-04）。其余失败仍保留内容供重试。
      const next =
        action.errorCode === 'ERR_DIR_CHANGED'
          ? invalidateLevel(levels, action.dir, 'ERR_DIR_CHANGED')
          : failLevel(levels, action.dir, action.errorCode);
      return withTreeLevels(state, action.projectId, next);
    }

    case 'TREE_RESET':
      // 只作废这一个项目；其他项目的层表引用原样保留（T-16）
      return withTreeLevels(state, action.projectId, resetLevels());

    /**
     * 显示隐藏项（UX-02C-03-P1）。
     *
     * 只翻开关：层表由调用方随后 `TREE_RESET` + 重新拉取。这里刻意**不**顺手清层，
     * 因为 reducer 无法保证"清完之后一定有人重新加载"，那会把树留在空白状态。
     */
    case 'SET_SHOW_HIDDEN':
      return state.showHidden === action.value ? state : { ...state, showHidden: action.value };

    /* ---- UX-02C-03-P2-02：回收区 ---- */

    /**
     * 开始读取：保留已有条目（避免列表闪空），只把"加载中"打开。
     * 旧错误一并清掉——用户点了重试之后还挂着上一次的红字，会以为重试没生效。
     */
    case 'TRASH_LOAD_BEGIN': {
      const previous = state.trashByProject[action.projectId];
      return {
        ...state,
        trashByProject: {
          ...state.trashByProject,
          [action.projectId]: {
            entries: previous?.entries ?? [],
            count: previous?.count ?? 0,
            loaded: previous?.loaded ?? false,
            loading: true,
            errorCode: null,
            errorMessage: null,
            busyOpIds: previous?.busyOpIds ?? [],
            busyOwners: previous?.busyOwners ?? {},
            unconfirmedOpIds: previous?.unconfirmedOpIds ?? [],
          },
        },
      };
    }

    case 'TRASH_LOADED':
      return {
        ...state,
        trashByProject: {
          ...state.trashByProject,
          [action.projectId]: {
            entries: action.entries,
            count: action.count,
            loaded: true,
            loading: false,
            errorCode: null,
            errorMessage: null,
            // 列表刷新不结束恢复：在途集合只由 TRASH_BUSY 改，
            // 否则刷新回来的那一刻按钮又变回可点，用户会以为"上一次没生效"。
            busyOpIds: state.trashByProject[action.projectId]?.busyOpIds ?? [],
            busyOwners: state.trashByProject[action.projectId]?.busyOwners ?? {},
            /*
             * 「待核对」可以被一次**成功的**列表刷新收敛：列表里该记录已经落到终态
             * （或记录已不存在），说明结论已经有了，再拦着用户没有意义。
             * 注意这里只处理 unconfirmed——在途请求还没回来，不能提前放开。
             */
            unconfirmedOpIds: (state.trashByProject[action.projectId]?.unconfirmedOpIds ?? []).filter(
              (opId) => {
                const record = action.entries.find((entry) => entry.opId === opId);
                return record !== undefined && !TRASH_TERMINAL_STATES.has(record.state);
              },
            ),
          },
        },
      };

    /**
     * 读取失败：**不覆盖已有条目**。
     *
     * 覆盖成空列表等于告诉用户"回收区里什么都没有"——那正是最危险的一种谎报。
     * 在途/未确认标记同样保留：刷新失败不构成"可以再试一次"的依据。
     */
    case 'TRASH_LOAD_ERROR': {
      const previous = state.trashByProject[action.projectId];
      return {
        ...state,
        trashByProject: {
          ...state.trashByProject,
          [action.projectId]: {
            entries: previous?.entries ?? [],
            count: previous?.count ?? 0,
            loaded: previous?.loaded ?? false,
            loading: false,
            errorCode: action.errorCode,
            errorMessage: action.message,
            busyOpIds: previous?.busyOpIds ?? [],
            busyOwners: previous?.busyOwners ?? {},
            unconfirmedOpIds: previous?.unconfirmedOpIds ?? [],
          },
        },
      };
    }

    /**
     * 单飞标记只动一个 `opId`，而且**只有发起它的那个工作区身份能结束它**
     * （UX-02C-03-P2-02-R1.2）。
     *
     * 场景：A 的恢复还在途 → 切到 B → B 恢复同 `opId`（不同磁盘、不同记录）→ A 的请求
     * 这时才回来。它的 `finally` 带的是 A 的身份键，与这里记的 B 不相等，于是被丢弃；
     * B 的“恢复中”不会被别人的收尾抹掉。A→B→A 也成立：代次不同，键就不同。
     */
    case 'TRASH_BUSY': {
      const previous = state.trashByProject[action.projectId];
      const owners = previous?.busyOwners ?? {};

      // 结束在途：必须是自己发起的那一条
      if (!action.busy && owners[action.opId] !== action.scope) return state;

      const ids = previous?.busyOpIds ?? [];
      const next = toggleId(ids, action.opId, action.busy);
      const ownerChanged = action.busy && owners[action.opId] !== action.scope;
      if (next === null && !ownerChanged) return state;

      const nextOwners = { ...owners };
      if (action.busy) nextOwners[action.opId] = action.scope;
      else delete nextOwners[action.opId];

      return {
        ...state,
        trashByProject: {
          ...state.trashByProject,
          [action.projectId]: {
            entries: previous?.entries ?? [],
            count: previous?.count ?? 0,
            loaded: previous?.loaded ?? false,
            loading: previous?.loading ?? false,
            errorCode: previous?.errorCode ?? null,
            errorMessage: previous?.errorMessage ?? null,
            busyOpIds: next ?? ids,
            busyOwners: nextOwners,
            unconfirmedOpIds: previous?.unconfirmedOpIds ?? [],
          },
        },
      };
    }

    /** 未确认标记同样只动一个 `opId`，且不会被列表刷新顺手清掉。 */
    case 'TRASH_UNCONFIRMED': {
      const previous = state.trashByProject[action.projectId];
      const next = toggleId(previous?.unconfirmedOpIds ?? [], action.opId, action.pending);
      if (next === null) return state;
      return {
        ...state,
        trashByProject: {
          ...state.trashByProject,
          [action.projectId]: {
            entries: previous?.entries ?? [],
            count: previous?.count ?? 0,
            loaded: previous?.loaded ?? false,
            loading: previous?.loading ?? false,
            errorCode: previous?.errorCode ?? null,
            errorMessage: previous?.errorMessage ?? null,
            busyOpIds: previous?.busyOpIds ?? [],
            busyOwners: previous?.busyOwners ?? {},
            unconfirmedOpIds: next,
          },
        },
      };
    }

    /**
     * UX-02C-02：Host 明确 APPLIED 之后才清理旧路径。
     *
     * - 旧路径本身与它下面所有层缓存全部删除（目录改名/移动后旧 dir 键已失效）；
     * - 新路径下的层也清掉，避免残留一份改名前的同名层；
     * - expandedByProject 里指向旧路径的节点 id（`dir:<projectId>/<rel>`）作废，
     *   否则一个已不存在的目录会一直显示为展开；
     * - 指向旧路径的选择记录清空；标签、草稿与其它项目一概不动。
     */
    case 'TREE_STRUCTURE_CHANGED': {
      const { projectId, sourcePath, targetPath } = action;
      const levels = state.treeByProject[projectId] ?? {};
      const nextLevels: Record<string, TreeLevels[string]> = {};
      const stale = (dir: string, prefix: string): boolean =>
        dir === prefix || dir.startsWith(`${prefix}/`);
      for (const [dir, level] of Object.entries(levels)) {
        if (stale(dir, sourcePath) || stale(dir, targetPath)) continue;
        nextLevels[dir] = level;
      }
      const expanded = state.expandedByProject[projectId] ?? {};
      const nextExpanded: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(expanded)) {
        const slash = key.indexOf('/');
        const rel = slash < 0 ? key : key.slice(slash + 1);
        if (stale(rel, sourcePath)) continue;
        nextExpanded[key] = value;
      }
      const selected = state.selectedByProject[projectId];
      const nextSelected =
        selected && (selected === sourcePath || selected.includes(`/${sourcePath}`))
          ? null
          : selected;
      return {
        ...withTreeLevels(state, projectId, nextLevels),
        expandedByProject: { ...state.expandedByProject, [projectId]: nextExpanded },
        selectedByProject: { ...state.selectedByProject, [projectId]: nextSelected ?? null },
      };
    }

    case 'TOGGLE_PROJECT_NODE': {
      const current = state.expandedByProject[action.projectId] ?? {};
      return {
        ...state,
        expandedByProject: {
          ...state.expandedByProject,
          [action.projectId]: { ...current, [action.path]: !current[action.path] },
        },
      };
    }

    case 'SELECT_PROJECT_NODE':
      return {
        ...state,
        selectedByProject: {
          ...state.selectedByProject,
          [action.projectId]: action.path,
        },
      };

    case 'NOTICE':
      return { ...state, notice: action.message };

    default:
      return state;
  }
}

/* ------------------------------------------------------------------ */
/* 导出入口：两条"记录级"投影                                          */
/* ------------------------------------------------------------------ */

/**
 * 文档记录代次：**唯一**的分配点。
 *
 * 为什么放在 reducer 外面：分配时机就是"文档记录被创建 / 移除"这件事本身，
 * 而不是某一个 action。写在 case 里迟早会漏（B3 的 `OPEN_TAB_BACKGROUND` 就直接
 * 拼数组、绕过 `upsertDoc`）；放在唯一出口做集合差分，任何新 action 都不可能忘记。
 *
 * 规则：新增的 docId 领一个新号，消失的 docId 交回号。于是"关掉再打开同一个文件"
 * 必然换号，而"一直开着"永远不换——这正是迟到响应需要的那一层身份。
 */
function withDocLifecycle(prev: WorkspaceState, next: WorkspaceState): WorkspaceState {
  if (next === prev) return next;
  // 数组引用相同 ⇒ 元素集合相同 ⇒ 没有新增/移除，代次不需要动
  if (next.tabs === prev.tabs) return next;

  const before = new Set(prev.tabs.map((tab) => tab.docId));
  const after = new Set(next.tabs.map((tab) => tab.docId));

  let lifecycle = prev.docLifecycle;
  let serial = prev.docLifecycleSerial;
  let changed = false;

  for (const docId of before) {
    if (after.has(docId)) continue;
    if (!(docId in lifecycle)) continue;
    const copy = { ...lifecycle };
    delete copy[docId];
    lifecycle = copy;
    changed = true;
  }
  for (const docId of after) {
    if (before.has(docId)) continue;
    serial += 1;
    lifecycle = { ...lifecycle, [docId]: serial };
    changed = true;
  }

  if (!changed) return next;
  return { ...next, docLifecycle: lifecycle, docLifecycleSerial: serial };
}

/**
 * `DocTab.viewId` 的**派生化**（R1 / D 项）。
 *
 * B3 让它半真半假：新建时由响应写入，之后可能一直指向一个已经关闭的 View。这里把
 * 它变成实例表的投影——**有实例时**恒等于 `hostViewIdForDoc`（第一个已绑定的实例），
 * 于是它不可能比真实实例活得更久；没有实例时保持原值（旧状态与夹具兼容），但那种
 * 状态本身不具备 Host 能力：请求侧一律走 `hostViewIdOf`，不读这个字段。
 */
function withDocViewProjection(state: WorkspaceState): WorkspaceState {
  if (state.tabs.length === 0) return state;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (instancesOfDoc(state.viewInstances, tab.docId).length === 0) return tab;
    const derived = hostViewIdForDoc(state.viewInstances, tab.docId);
    if ((tab.viewId ?? null) === derived) return tab;
    changed = true;
    return { ...tab, viewId: derived };
  });
  return changed ? { ...state, tabs } : state;
}

/**
 * 去掉**指向已不存在文档**的实例（R1）。
 *
 * "实例指向真实存在的文档"本来就是硬不变量（`viewLifecycleReport` 会报错）。这条
 * 清理只处理一种情况：状态被**绕过 reducer** 改动过——最典型的是"页面刷新"在测试
 * 里的模拟（`tabs.length = 0` 之后实例表还留着上一轮的东西）。真实浏览器里刷新会
 * 丢掉整个进程内状态，但测试与未来的热重载都可能造出这种"半清空"状态。
 *
 * 为什么不在这里顺手关闭 Host View：这些 View 属于**上一个页面**，本页没有它们的
 * 生命周期凭据（页面身份变了），正确的处理是页面级回收（`reclaimPageViews`）。
 * 这里只保证"状态里不再有指向空气的实例"，不假装关掉任何东西。
 */
function withDanglingInstances(state: WorkspaceState): WorkspaceState {
  if (Object.keys(state.viewInstances).length === 0) return state;
  const docIds = new Set(state.tabs.map((tab) => tab.docId));
  const dangling = Object.values(state.viewInstances).filter(
    (instance) => !docIds.has(instance.docId),
  );
  if (dangling.length === 0) return state;

  let viewInstances = state.viewInstances;
  let viewGroups = state.viewGroups;
  for (const instance of dangling) {
    viewInstances = removeViewInstance(viewInstances, instance.viewInstanceId);
    viewGroups = removeInstance(viewGroups, instance.viewInstanceId);
  }
  return withDerivedUi({ ...state, viewInstances, viewGroups });
}

/**
 * 工作区状态迁移的唯一入口。
 *
 * 内层 `reduceWorkspace` 只做各 action 自己的事；出口再维护两条**全局不变量**——
 * 文档代次（`docLifecycle`）与兼容投影（`tab.viewId`）。分成内外两层是有意的：
 * 把这两件事塞进每个 case 一定会漏，而漏掉的后果（迟到响应绑错文档、用已关闭的
 * viewId 发请求）恰恰是最难在评审里看出来的那类缺陷。
 */
export function workspaceReducer(state: WorkspaceState, action: WorkspaceAction): WorkspaceState {
  if(action.type==='RESOURCE_COMPARE_COMMIT')return applyResourceComparison(state,action.steps,workspaceReducer);
  if(action.type==='RESOURCE_LAYOUT_RESTORE')return applyResourceLayoutRestore(state,action,workspaceReducer);
  let seed=state;
  if(action.type==='RESOURCE_PANE_COMMIT'&&action.split){
    const split=action.split;
    if(action.focusGroupId!==split.newGroupId||state.viewGroups[split.newGroupId])return state;
    const selected=action.resources.selected.find(x=>x.groupId===split.newGroupId);
    const resource=action.resources.views.find(v=>v.groupId===split.newGroupId&&v.viewInstanceId===selected?.viewInstanceId);
    if(!resource||!hasCurrentResourceAnchor(state,resource.reference))return state;
    seed=splitGroupIn(state,{...split,type:'SPLIT_GROUP',empty:true});
    if(seed===state)return state;
  }
  const focusGroup=action.type==='RESOURCE_PANE_COMMIT'?action.focusGroupId:action.type==='TOGGLE_PANE_MAXIMIZED'?action.groupId:undefined;
  const coreAction:WorkspaceAction=focusGroup?{type:'FOCUS_GROUP',groupId:focusGroup}:action;
  const next=withDocViewProjection(withDocLifecycle(state,withDanglingInstances(reduceWorkspace(seed,coreAction))));
  const resources=withPaneResources(state,next,action);
  if(action.type==='RESOURCE_PANE_COMMIT'&&action.split&&!resources.paneResources?.selected.some(x=>x.groupId===action.split?.newGroupId))return state;
  return withPanePresentation(state,resources,action);
}
