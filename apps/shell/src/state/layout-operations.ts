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
  V1_MAX_SPLIT_RATIO,
  V1_MIN_SPLIT_RATIO,
  findPaneByGroup,
  layoutPaneCount,
  listPanes,
  type LayoutNode,
  type LayoutOrientation,
  type LayoutProblem,
} from './layout-tree.ts';
import type {
  LayoutMode,
  WorkspaceAction,
  WorkspaceState,
  SplitPosition,
} from './types.ts';
import {
  LEGACY_LAYOUT_IDS,
  visibleGroupIds,
  type ViewGroupState,
} from './workspace-view-groups.ts';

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
 * 树的连续比例 → V1 的整数百分比（FIX-03）。
 *
 * **V1 接受 1% 量化**，不要求严格无损，理由与规则都写在这里而不是散在调用点：
 *
 * - 拖动产生的是任意浮点比例（`offset / span`，例如 0.4123）。要求"必须能被整数
 *   百分比精确表达"，等于**只要用户拖过一次分隔条，布局就再也存不下来**——那不是
 *   严谨，是把持久化关掉；
 * - 量化规则唯一：`Math.round(ratio * 100)`，事后夹进 25~75。恢复时
 *   `percent / 100` 还原成树的比例，误差恒 ≤ 0.5 个百分点；
 * - 量化是**幂等**的（`quantize(quantize(x)) === quantize(x)`），因此
 *   "保存 → 恢复 → 再保存"写出来的字节完全一致，不会在两次启动之间漂移。
 *
 * 注意夹紧只发生在 `percent` 上，不会把一棵 0.9 的树"救"成可表达：见
 * `isV1ExpressibleRatio` —— 量化的结果本身必须在 V1 的取值域内。
 */
export function v1SplitPercent(ratio: number): number {
  if (!Number.isFinite(ratio)) return V1_MIN_SPLIT_RATIO;
  return Math.round(ratio * 100);
}

/** 量化后的百分比是否落在 V1 的真实取值域（25~75 的整数）。 */
export function isV1ExpressibleRatio(ratio: number): boolean {
  const percent = v1SplitPercent(ratio);
  return Number.isInteger(percent) && percent >= V1_MIN_SPLIT_RATIO && percent <= V1_MAX_SPLIT_RATIO;
}

/**
 * 一个组是否"持有东西"——有实例，或至少有一个活动实例。
 *
 * 只看 `viewInstanceIds.length` 会漏掉不一致状态（活动实例指向一个已经不在集合里的
 * 实例）：那种组一旦被丢下，用户就会看到一个"凭空消失的文档"。
 */
function holdsContent(group: ViewGroupState | undefined): boolean {
  if (group === undefined) return false;
  return group.viewInstanceIds.length > 0 || group.activeViewInstanceId !== null;
}

/**
 * V1 快照里两个窗格槽分别该写哪个组（FIX-01）。
 *
 * 这是本轮修复的核心：V1 的两个槽是**两个不同的逻辑槽位**，不是"同一份内容的两个
 * 副本"。旧实现按"第一个 Pane → primary、没有第二个就退回兼容 secondary"取组，
 * 于是"只看得见 secondary 那一格"的布局会把**同一个组**同时写进两个槽——恢复时
 * 两个组都拿到文档 A，凭空多出一个重复实例。
 *
 * 规则：
 *
 * 0. **窗格数只能是 1 或 2**（FIX2-01）。三个以上一律 `null`，哪怕它们全是空窗格；
 * 1. **两个窗格**：按树顺序 `[primary, secondary]`，两槽必然是不同组。槽外任何组
 *    只要持有内容就没有地方写 → 不可表达；
 * 2. **一个窗格**：可见组**一律映射到 primary 槽**（V1 的单视图槽只有 primary
 *    会显示，位置语义以"看得见"为准，与组身份无关——组身份从来不进 V1 记录）；
 *    第二个槽必须是一个**独立的休眠组**：优先取唯一那个持有内容的（V1 用它记住
 *    "下次分屏显示什么"），其次是兼容 `secondary` 组，再其次任意空休眠组；
 * 3. 带内容的槽外组超过一个 → 返回 `null`（V1 只有一个 secondary 槽，多出来的
 *    归属写不下，写下去就是静默丢失）。
 *
 * 返回 `null` = 这份布局**不可表达**，调用方必须放弃写入，绝不能覆盖既有快照。
 */
export interface LegacySlotPlan {
  /** 写进 `panes.primary` 的组。 */
  readonly primaryGroupId: string;
  /** 写进 `panes.secondary` 的组；`null` 表示那个槽是空的。 */
  readonly secondaryGroupId: string | null;
  /** 写进 `ui.layout` 的结构（单窗格 / 左右两格）。 */
  readonly layout: LayoutMode;
  /** 写进 `ui.splitRatio` 的整数百分比。 */
  readonly splitPercent: number;
}

export function planLegacySlots(state: WorkspaceState): LegacySlotPlan | null {
  const panes = listPanes(state.layoutTree);
  const root = state.layoutTree.root;
  /*
   * 形状守卫必须**先**挡住窗格数量（FIX2-01）。
   *
   * V1 只有两种形状：一个窗格，或左右并排的两个窗格。下面只剩"两格"与"单格"两个
   * 分支，如果这里不显式拒绝 3 个以上，单格分支就会把第 3、4 个窗格当成不存在：
   * 可见的第一格写进 primary 槽、某个休眠组写进 secondary 槽，剩下两格的归属静默
   * 消失——而且这份有损快照会**覆盖**存储里原本有效的那份。
   *
   * 注意这跟"槽外组有没有内容"是两件事：三个**全空**的窗格没有任何槽外内容，
   * 但它的形状照样是 V1 写不出来的，必须在这里就否掉。
   */
  if (panes.length !== 1 && panes.length !== 2) return null;

  if (panes.length === 2) {
    if (root.type !== 'split') return null;
    // 旧 'vertical' = 分隔条竖着 = 左右并排；上下堆叠在 V1 里没有形状可写
    if (root.orientation !== 'horizontal') return null;
    if (!isV1ExpressibleRatio(root.ratio)) return null;
    const [first, second] = panes;
    if (state.focusedGroupId !== first.groupId && state.focusedGroupId !== second.groupId) {
      return null;
    }
    for (const [groupId, group] of Object.entries(state.viewGroups)) {
      if (groupId === first.groupId || groupId === second.groupId) continue;
      if (holdsContent(group)) return null;
    }
    return {
      primaryGroupId: first.groupId,
      secondaryGroupId: second.groupId,
      layout: 'vertical',
      splitPercent: v1SplitPercent(root.ratio),
    };
  }

  const visible = panes[0].groupId;
  // `focusedPane` 只有两个取值：焦点必须落在真正可见的那一格里
  if (state.focusedGroupId !== visible) return null;

  const dormant = Object.keys(state.viewGroups).filter((groupId) => groupId !== visible);
  const withContent = dormant.filter((groupId) => holdsContent(state.viewGroups[groupId]));
  // V1 只有一个 secondary 槽：两个休眠组都持有内容时，必有一个的归属写不下
  if (withContent.length > 1) return null;
  const secondaryGroupId =
    withContent[0] ??
    (dormant.includes(LEGACY_LAYOUT_IDS.secondaryGroupId)
      ? LEGACY_LAYOUT_IDS.secondaryGroupId
      : (dormant[0] ?? null));

  return {
    primaryGroupId: visible,
    secondaryGroupId,
    layout: 'single',
    // 单窗格时 `splitRatio` 只是"下次分屏用多少"的偏好，不是树上的比例
    splitPercent: state.splitRatio,
  };
}

/**
 * 这份布局能不能被 **V1 快照无损表达**（G 项）——**写入判据**。
 *
 * V1 只有 `layout: 'single' | 'vertical'` + 一个整数 `splitRatio` + 两个窗格槽。
 * 判据全部收敛在 `planLegacySlots` 里（槽位分配 / 方向 / 比例量化 / 槽外内容），
 * 这里只回答"有没有一个安全的映射"。返回 false 时调用方**不得写入**，既有快照
 * 一个字节都不动。
 *
 * 注意判据**不**要求 Pane 的组身份等于 `legacy-group:*`：组身份根本不进 V1 记录，
 * 恢复时总是重建兼容身份。要求字面量相等会让"用新界面分一次屏"直接失去布局
 * 持久化，而那份布局其实完全能被旧格式描述。
 *
 * 同时用于**按钮可用性**（`DocumentToolbar` 的旧布局接口）：形状写不下时那些入口
 * 本身就没有意义，禁用是对的。
 */
export function legacyExpressible(state: WorkspaceState): boolean {
  return planLegacySlots(state) !== null;
}

/**
 * **独立的组内标签成员关系**能不能被 V1 快照表达（UI-F03-B4-R4-01 / G 项）。
 *
 * V1 记录的是"全局文档列表 + 最多两个窗格各自的活动文档"。它从来没有"某一格有
 * 哪几个标签、按什么顺序"这一维——上一轮界面上只有一个全局标签栏，所以这个
 * 缺失不显眼；R4-01 之后每一格有**自己**的标签集合，它就变成真实的信息缺口：
 *
 * - 单窗格里打开 3 份文档、第 2 份是活动的 → V1 能记下 3 条文档记录与"活动的是
 *   第 2 份"，但**记不下**"这 3 份都属于这一格、顺序如此"。恢复出来是一格 + 两条
 *   没有视图的记录：文档还在（可以去「已打开文档」里重新放进来），**关联与顺序
 *   没了**；
 * - 两个窗格各 1 份文档 → 完全可表达（两个槽就是两格的活动文档），标签顺序也
 *   只有一项，没有缺口。
 *
 * 因此判据是"**每个组最多一个实例**"：组内只有一个实例时，它的顺序信息是空的，
 * 成员关系就是"活动的那一份"，V1 恰好能表达；两个以上就一定有归属/顺序写不下。
 *
 * ## 这个判据**不**接进写入守卫（与 `legacyExpressible` 的分工）
 *
 * 它只用于**界面披露**：`DocumentToolbar` 据此说明"组内标签与顺序不会跨页面恢复"，
 * 避免用户以为"我明明开着三份，刷新回来自动就回来了"。
 *
 * 不进 `serializeWorkspace` 的写入守卫，理由是**信息论的**，不是偷懒：
 *
 * 1. **V1 从来没有承载过这一维**，所以任何一份 V1 记录里都**不含有**组内成员关系，
 *    用新记录覆盖它销毁不了它本来就没有的东西。形状守卫完全不同——三格布局压进
 *    V1 会丢掉"第三格归谁、比例多少、焦点在哪"这些 V1 **本来能承载**的信息，
 *    那才是必须拒绝写入的场合；
 * 2. 一旦按"组内 ≥2 个实例就不写"，**任何开了两个标签的窗格**都会永久停止布局
 *    持久化：形状、比例、焦点、活动文档、当前项目**全部**跟着不再保存。为了一个
 *    从来写不进去的维度，把能写进去的东西全丢掉，代价远大于收益；
 * 3. 它会让持久化契约**自相矛盾**：S11-C 的 `AS-01` / `DR-*` / `IX-*` 系列前提是
 *    "记录里有 8 个标签"（把 8 份文档开在同一个窗格里再保存）。按封锁写法这份记录
 *    **永远写不出来**，那些契约既无法满足也无法验证。
 *
 * 写入侧照常记录"全部文档 + 两个窗格各自的活动文档"：恢复之后每份文档都还在记录里
 * （`openedDocuments`：无实例的记录不自动删除，脏草稿也不删），只是未必回到原来
 * 那一格——用户可以在「已打开文档」里把它放回去。完整的 V1+ 升级留给后续持久化轮次。
 */
export function legacyTabMembershipExpressible(state: WorkspaceState): boolean {
  for (const group of Object.values(state.viewGroups)) {
    if (group.viewInstanceIds.length > 1) return false;
  }
  return true;
}

/**
 * 界面披露用的汇总：这份工作区在刷新后**会丢掉哪些东西**（提示文案按此分岔）。
 *
 * 两种原因刻意分开，因为用户能做的补救完全不同：
 * - `shape`：三格以上 / 上下分屏 / 比例不可量化 / 槽外有内容 → 布局形状与比例不恢复，
 *   而且写入守卫会拒绝写，旧快照保持不动；
 * - `membership`：某一格里有多个标签 → 形状照常写，但"这一格有哪些标签、什么顺序"
 *   V1 里没有字段可写，刷新后这些文档回到「已打开文档」里。
 */
export function legacySnapshotGaps(state: WorkspaceState): {
  readonly shape: boolean;
  readonly membership: boolean;
} {
  return { shape: planLegacySlots(state) === null, membership: !legacyTabMembershipExpressible(state) };
}
