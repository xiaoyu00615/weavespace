/**
 * 通用布局操作的**计划层**（UI-F03-B4-R3 / A 项）。
 *
 * 这个模块只做两件事，都不碰状态：
 *
 * 1. **身份分配**：分割 / 恢复需要新的 PaneNode、SplitNode、ViewGroup 身份。
 *    reducer 里禁止 `Date.now` / `Math.random`（同一份状态重放必须得到同一棵
 *    树，否则测试、热重载与"派发两次"都无从复现），因此身份在这里按**现有身份
 *    的最大序号 +1** 确定性地算出来，随 action 传进去。
 * 2. **可行性预判**：目标组在不在树上、有没有超出窗格上限、这份布局 V1 能不能
 *    无损表达。预判只用来给用户一个明确结论（禁用按钮 / 提示），**不是**权威：
 *    真正的判定在 reducer 与冻结的 `layout-tree` 模型里，两边同时拒绝才动手。
 *
 * 刻意**不**在这里做任何结构变换：`splitPane` / `mergePane` / `setSplitRatio`
 * 是冻结的核心算法，只允许被调用，不允许被重新实现一遍。
 */
import {
  MAX_LAYOUT_PANES,
  findPaneByGroup,
  layoutPaneCount,
  listPanes,
  type LayoutNode,
  type LayoutOrientation,
  type LayoutProblem,
} from './layout-tree.ts';
import type { WorkspaceAction, WorkspaceState, SplitPosition } from './types.ts';
import { LEGACY_LAYOUT_IDS, visibleGroupIds } from './workspace-view-groups.ts';

export type { SplitPosition };

/**
 * 计划被拒的原因。
 *
 * 与 `LayoutProblem` 分开：那些是**模型**对一棵树的结论，这些是**界面动作**
 * 在动手之前就能给出的结论（比如"这个组已经是可见的，不需要恢复"）。
 */
export type LayoutPlanProblem =
  | 'group-not-found'
  | 'group-not-visible'
  | 'group-already-visible'
  | 'pane-limit-exceeded'
  | 'empty-identity';

export type SplitGroupAction = Extract<WorkspaceAction, { type: 'SPLIT_GROUP' }>;
export type ShowGroupAction = Extract<WorkspaceAction, { type: 'SHOW_GROUP' }>;

export type LayoutPlan<TAction> =
  | { readonly ok: true; readonly action: TAction }
  | { readonly ok: false; readonly code: LayoutPlanProblem | LayoutProblem };

const PANE_PREFIX = 'pane:';
const SPLIT_PREFIX = 'split:';
const GROUP_PREFIX = 'group:';
const NUMERIC_SUFFIX = /^[0-9]+$/;

/** 遍历一次树收集节点身份（只读，不改结构）。 */
function collectNodeIds(node: LayoutNode, into: Set<string>): void {
  into.add(node.nodeId);
  if (node.type === 'split') {
    collectNodeIds(node.children[0], into);
    collectNodeIds(node.children[1], into);
  }
}

/**
 * 在给定前缀下取"最大序号 +1"。
 *
 * 只认纯数字后缀：`legacy-pane:primary` 这类语义身份不参与编号，于是新建的
 * 身份永远落在 `pane:1` / `pane:2` … 这一族里，不会与兼容身份相撞。
 * 已被占用的身份由调用方放进 `taken`，因此这里不需要再判重。
 */
function nextIdentity(prefix: string, taken: ReadonlySet<string>): string {
  let max = 0;
  for (const id of taken) {
    if (!id.startsWith(prefix)) continue;
    const suffix = id.slice(prefix.length);
    if (!NUMERIC_SUFFIX.test(suffix)) continue;
    const value = Number(suffix);
    if (value > max) max = value;
  }
  return `${prefix}${max + 1}`;
}

interface AllocatedIdentity {
  readonly newPaneNodeId: string;
  readonly newSplitNodeId: string;
  readonly newGroupId: string;
}

/**
 * 一次操作需要的新身份。
 *
 * 三者在**同一拍**算完并一起传出去：分开算会让"分割"与"恢复"各自看到不同的
 * 已用集合，两个操作并发时可能撞在同一个 `pane:n` 上。
 */
function allocateIdentity(state: WorkspaceState): AllocatedIdentity {
  const nodeIds = new Set<string>();
  collectNodeIds(state.layoutTree.root, nodeIds);
  const groupIds = new Set<string>(Object.keys(state.viewGroups));
  return {
    newPaneNodeId: nextIdentity(PANE_PREFIX, nodeIds),
    newSplitNodeId: nextIdentity(SPLIT_PREFIX, nodeIds),
    newGroupId: nextIdentity(GROUP_PREFIX, groupIds),
  };
}

export interface SplitRequest {
  readonly groupId: string;
  readonly orientation: LayoutOrientation;
  readonly position?: SplitPosition;
  readonly ratio?: number;
}

/**
 * 规划一次"在某个窗格上再分割"。
 *
 * 拒绝条件都在动手之前：目标组不是当前布局里的 Pane（休眠组、已收起的组、
 * 拼错的身份），或者已经到窗格上限。深度由模型判——它比这里更清楚新 split
 * 落在第几层。
 */
export function planSplitLayout(
  state: WorkspaceState,
  request: SplitRequest,
): LayoutPlan<SplitGroupAction> {
  if (request.groupId === '') return { ok: false, code: 'empty-identity' };
  if (findPaneByGroup(state.layoutTree, request.groupId) === null) {
    return { ok: false, code: 'group-not-visible' };
  }
  if (layoutPaneCount(state.layoutTree) >= MAX_LAYOUT_PANES) {
    return { ok: false, code: 'pane-limit-exceeded' };
  }
  const identity = allocateIdentity(state);
  return {
    ok: true,
    action: {
      type: 'SPLIT_GROUP',
      groupId: request.groupId,
      orientation: request.orientation,
      position: request.position ?? 'second',
      ...identity,
      ...(request.ratio === undefined ? {} : { ratio: request.ratio }),
    },
  };
}

export interface ShowRequest {
  readonly groupId: string;
  /** 在哪个可见窗格上再分割；缺省是当前焦点组。 */
  readonly targetGroupId?: string;
  readonly orientation?: LayoutOrientation;
  readonly position?: SplitPosition;
  readonly ratio?: number;
}

/**
 * 规划一次"把休眠组放回布局"。
 *
 * 组身份原样带回去（`groupId` 就是恢复目标），因此实例集、活动实例与展示模式
 * 都不需要搬动——它们本来就还在 `viewGroups` 里，只是这个组暂时没有 Pane。
 */
export function planShowGroup(
  state: WorkspaceState,
  request: ShowRequest,
): LayoutPlan<ShowGroupAction> {
  if (state.viewGroups[request.groupId] === undefined) {
    return { ok: false, code: 'group-not-found' };
  }
  if (visibleGroupIds(state.layoutTree).includes(request.groupId)) {
    return { ok: false, code: 'group-already-visible' };
  }
  const targetGroupId = request.targetGroupId ?? state.focusedGroupId;
  if (findPaneByGroup(state.layoutTree, targetGroupId) === null) {
    return { ok: false, code: 'group-not-visible' };
  }
  if (layoutPaneCount(state.layoutTree) >= MAX_LAYOUT_PANES) {
    return { ok: false, code: 'pane-limit-exceeded' };
  }
  const identity = allocateIdentity(state);
  return {
    ok: true,
    action: {
      type: 'SHOW_GROUP',
      groupId: request.groupId,
      targetGroupId,
      orientation: request.orientation ?? 'horizontal',
      position: request.position ?? 'second',
      newPaneNodeId: identity.newPaneNodeId,
      newSplitNodeId: identity.newSplitNodeId,
      ...(request.ratio === undefined ? {} : { ratio: request.ratio }),
    },
  };
}

/**
 * 当前处于**休眠**状态的组（在 `viewGroups` 里，但布局树里没有它的 Pane）。
 *
 * 休眠组不参与渲染、拿不到焦点，但内容（实例 / 活动实例 / 模式 / 草稿）都在。
 * 界面用这个列表提供"恢复窗格"入口——没有它，一个被收起的组就真的找不回来了。
 * 顺序按 `viewGroups` 的键顺序，稳定可断言。
 */
export function dormantGroupIds(state: WorkspaceState): readonly string[] {
  const visible = new Set(visibleGroupIds(state.layoutTree));
  return Object.keys(state.viewGroups).filter((groupId) => !visible.has(groupId));
}

/**
 * 这份布局能不能被 **V1 快照无损表达**（G 项）。
 *
 * V1 只有 `layout: 'single' | 'vertical'` + 一个整数 `splitRatio` + 两个窗格槽
 * （`panes.primary` / `panes.secondary`）。因此"可表达"的判据必须覆盖四个维度，
 * 只看窗格数量是不够的：
 *
 * 1. **窗格数量与形状**：单窗格，或左右并排的两个窗格。三格以上、上下分屏都
 *    没有地方写（`'vertical'` 在旧语义里指"分隔条竖着"= 左右并排，不是上下堆叠）；
 * 2. **方向**：两格时根节点必须是 `horizontal`；
 * 3. **比例**：V1 的 `splitRatio` 是 25~75 的整数百分比。一棵 0.9 的树投影成 75
 *    是**有损**的，那种情况宁可整体不写；
 * 4. **无法编码的组关联**：窗口里那两个 Pane 之外的组，只要还持有实例，它的归属
 *    就没有地方写——写下去就是静默丢失。唯一的例外是单窗格时的兼容 `secondary`
 *    组：V1 一直用 `panes.secondary` 记住"下次分屏该显示什么"，恢复流程也据此
 *    把它放回休眠组，所以那一路仍然是可表达的。
 *
 * 注意判据**不**要求 Pane 的组身份等于 `legacy-group:*`：组身份根本不进 V1 记录，
 * 恢复时总是重建兼容身份。要求字面量相等会让"用新界面分一次屏"直接失去布局
 * 持久化，而那份布局其实完全能被旧格式描述。
 */
export function legacyExpressible(state: WorkspaceState): boolean {
  const panes = listPanes(state.layoutTree);
  const root = state.layoutTree.root;

  if (panes.length > 2) return false;
  if (panes.length === 2) {
    if (root.type !== 'split') return false;
    if (root.orientation !== 'horizontal') return false;
    const percent = Math.round(root.ratio * 100);
    if (percent < 25 || percent > 75) return false;
  }

  // `focusedPane` 只有两个取值：焦点必须落在真正可见的那一格里
  const slotGroups = new Set(panes.map((pane) => pane.groupId));
  if (!slotGroups.has(state.focusedGroupId)) return false;

  for (const [groupId, group] of Object.entries(state.viewGroups)) {
    if (slotGroups.has(groupId)) continue;
    if (group.viewInstanceIds.length === 0) continue;
    if (panes.length === 1 && groupId === LEGACY_LAYOUT_IDS.secondaryGroupId) continue;
    return false;
  }
  return true;
}
