/**
 * 启动恢复（S11-C / S11-C-R1）。
 *
 * 分阶段执行，每一步都可能降级，但**绝不虚构成功**：
 *
 * A. 界面局部：折叠状态、布局、分屏比例、查看模式、展开状态（裁到真实存在的目录）。
 * B. 校验 Host：拿工作区摘要、工作区模式、项目列表与 READY 状态（一律以服务器本次结果为准）。
 * C. 重建文件标签：逐个项目/路径核对，再走**现有的打开流程**拿到新的 sessionId / viewId。
 *
 * 五条纪律：
 * 1. 摘要不一致（换根、根被替换、项目组合变化）→ 只保留界面，不碰任何文件；
 * 2. 标签一律**后台登记**（`OPEN_TAB_BACKGROUND`），只有全部恢复完、且用户没有新交互时
 *    才把窗格指回原来的位置——恢复不能抢焦点（继承 G2-R2）；
 * 3. 单个文件失败只跳过它，不影响其余文件；迟到响应交由打开流程的模式守卫处理并释放 View；
 * 4. **有未确认内容的标签不自动重开**（DR-01）：正文没有持久化，重开只能拿到磁盘内容，
 *    把它显示成普通干净标签等于谎称"草稿已恢复"。这类标签只保留提示，由用户自己决定；
 * 5. 恢复全程**禁止自动写入**（AS-01…AS-03）：阶段 C 的状态是"残缺"的，写下去就会用
 *    2 个标签覆盖上次离开时的 8 个。门禁在第一个 await 之前合上，终态才放开。
 * 6. 被接管时**不留孤儿 View**（R1.2）：恢复不会再重开那些没处理完的文件，它们的
 *    旧 View 只能在这一刻回收（`reclaimStaleViews`）；回收被拒（最后一个脏视图）
 *    时如实保留，绝不为了清理而丢草稿。
 *
 * 这里不做：A2 的动态重绑定、STALE 会话回收、草稿正文持久化、`/api/edit|save|reload`。
 */
import type { OpenNodeResult, ReclaimSummary } from './open-document.ts';
import { LEGACY_LAYOUT_IDS } from './workspace-view-groups.ts';

/** 兼容桥里 secondary 组的固定身份（恢复流程只认这个，不自己拼字符串）。 */
const SECONDARY_GROUP_ID = LEGACY_LAYOUT_IDS.secondaryGroupId;
import type {
  ClientMode,
  LayoutMode,
  NavKey,
  PaneId,
  ResourceNodeState,
  WorkspaceAction,
  WorkspaceState,
  WorkspaceUiSnapshot,
} from './types.ts';
import type { WorkspaceMode } from '../client/client-api.ts';
import type { TreeLevels } from '../components/tree-model.ts';
import {
  folderIdsOf,
  isSafeRelativePath,
  isWorkspaceKey,
  pruneExpanded,
  uiRestoreOf,
  type PersistedPane,
  type PersistedTab,
  type PersistedWorkspaceV1,
  type WorkspaceStore,
  type StorageLike,
} from './workspace-persistence.ts';
import type { WorkspaceWriteGate } from './workspace-write-gate.ts';
import { identityOf, readPointer, readUnsavedMarks, type UnsavedMark } from './unsaved-marks.ts';
import type { KeyedBatch } from './unsaved-mark-plan.ts';

/**
 * 标记通道的内存状态（TASK-3C）：hints 与 carry **同一份快照**，一起换或都不换。
 * 与 Writer 的 `MarkStateSnapshot` 结构一致（不反向依赖 Writer）。
 */
export interface MarkMemorySnapshot {
  hints: readonly UnsavedMark[];
  adoptedCarry: readonly UnsavedMark[];
  retiredHistorical?: readonly UnsavedMark[];
}

export type RestoreSkipReason =
  | 'project-missing'
  | 'project-unavailable'
  | 'file-missing'
  | 'open-rejected'
  | 'mode-changed'
  /** 有未确认内容：按契约不自动重开（DR-01）。 */
  | 'unsaved-changes'
  /** 恢复被用户接管 / 模式切换打断，这条还没处理（AS-05）。 */
  | 'interrupted';

export interface RestoreSkip {
  projectId: string | null;
  path: string;
  reason: RestoreSkipReason;
  errorCode?: string | null;
}

export type RestoreStatus = 'empty' | 'ui-only' | 'restored' | 'interrupted';
export type RestoreReason =
  | 'no-snapshot'
  | 'host-unavailable'
  | 'workspace-mismatch'
  | 'superseded'
  | null;

export interface RestoreReport {
  status: RestoreStatus;
  reason: RestoreReason;
  workspaceKeyMatched: boolean;
  uiRestored: boolean;
  tabsRequested: number;
  tabsRestored: number;
  /**
   * 有未确认内容、因此**没有**自动重开的标签数（DR-01/DR-02）。
   * 正文没有持久化，所以这里永远不是"已恢复"——只是"还有提示待处理"。
   */
  draftsPending: number;
  skipped: RestoreSkip[];
  /**
   * 本次对"本页面遗留 View"的回收结果（UX-02C-02-R1.3）。
   *
   * `null` = 本轮没有尝试回收（没有注入回收能力、不在 live 模式、或只恢复了界面）。
   * 非 null 时三个计数必须都被如实呈现：`blocked` 是保护脏草稿的代价，
   * `failed` 是"这次没清理掉、下次改名可能被拦住"的唯一可观察信号。
   */
  reclaim: ReclaimSummary | null;
  notice: string;
}

export interface ConnectedWorkspace {
  workspaceKey: string | null;
  workspaceMode: WorkspaceMode;
}

export interface RestoreDeps {
  getState(): WorkspaceState;
  getMode(): ClientMode;
  dispatch(action: WorkspaceAction): void;
  store: WorkspaceStore;
  /** Independent metadata, read only after a current Host identity is confirmed. */
  marksStorage?: StorageLike | null;
  /** No-V1 startup: strictly read-only Host identity, never connectLive. */
  probeIdentity?(): Promise<ConnectedWorkspace | null>;
  /**
   * 写入闸门（AS-01…AS-05）。恢复期间必须挡住自动保存，
   * 否则残缺陷状态会覆盖完整记录。缺省时不做任何拦截（仅测试夹具可省略）。
   */
  gate?: WorkspaceWriteGate;
  /**
   * 连接 Host 并加载项目/资源；不可用时返回 null（此时只恢复界面）。
   * `isCancelled()` 供实现方在每次 await 之后自检：用户已经接管就不要把界面切进 live。
   */
  connectLive(isCancelled: () => boolean): Promise<ConnectedWorkspace | null>;
  /** 后台打开：复用 open-document 的并发合并、模式守卫与 View 释放。 */
  openInBackground(node: ResourceNodeState, projectId: string | null): Promise<OpenNodeResult>;
  /**
   * 回收**本页面**遗留的 View（UX-02C-02-R1.2 / R1.3）。
   *
   * 输入是"本次恢复**没有**重开的标签"（被接管后没处理完的，加上因
   * `open-rejected` / `file-missing` / `project-unavailable` / `unsaved-changes`
   * 被跳过的）。它们都不会再有 `/api/open` 去顺带清掉旧 View，只能在这里清；
   * 否则该项目会一直判定为"有活动编辑会话"，改名/移动被拦住——即使文件或项目
   * 随后恢复可用。实现方必须只处理同一页面实例、且不碰当前标签正在用的 View
   * （由 `open-document.ts` 的 `reclaimStaleViews` 保证）。
   *
   * 脏草稿由 Host 的 `closeView` 兜底拒绝，调用方**不得**为此丢弃内容。
   * 缺省（未注入）时跳过：回收是清理动作，不影响恢复结论。
   */
  reclaimStaleViews?(tabs: readonly PersistedTab[]): Promise<ReclaimSummary>;
  /**
   * 把一份**已经恢复**的文档放进另一个窗格，并保证那一格有**自己的** Host View
   * （UI-F03-B3）。
   *
   * 为什么恢复需要它：V1 只记录"哪个窗格看哪个标签"，完全不记录视图身份。当两个
   * 窗格指向同一份文档时，第一格接管重开时那个 View，第二格必须再向 Host 开一次——
   * 复用同一个 viewId 会让"关左边连右边一起消失"。
   *
   * 缺省（未注入）时退化为只建实例、不建 Host View：界面显示正确，但那一格暂时
   * 没有独立的视图，等下一次真正需要时再补。
   */
  /**
   * `isCurrent` 由恢复流程注入：token 一旦失效，这次绑定就不许写进状态
   * （View 仍会被释放或留痕，不会变成孤儿）。
   */
  openViewInGroup?(
    docId: string,
    groupId: string,
    options?: { isCurrent?: () => boolean },
  ): Promise<boolean>;
  /** 到达终态后回调（Provider 据此决定是否补一次提交）。 */
  onSettled?(report: RestoreReport): void;
}

export interface WorkspaceRestorer {
  /** 启动恢复。幂等：并发/重复调用返回同一个 Promise（StrictMode 不会重建 View）。 */
  restore(): Promise<RestoreReport>;
  /** 用户主动操作：此后的窗格指回必须放弃（标签本身仍继续后台登记）。 */
  noteInteraction(): void;
  lastReport(): RestoreReport | null;
  /**
   * 未确认内容提示（DR-02/DR-03）：未自动重开的脏标签。
   * 调用方必须把它们继续结转进写入，否则下一次自动保存就把提示抹掉了。
   */
  unsavedHints(): readonly PersistedTab[];
  /**
   * 被中断时还没处理完的标签（AS-05）：接管后的提交必须合并它们，不能只写当前界面。
   */
  pendingTabs(): readonly PersistedTab[];
  /**
   * 历史提示批次（TASK-3C）：每个批次携带**来源快照**的 `workspaceKey`。
   * 绝不使用当前 `state.workspaceKey` 补造身份。
   */
  hintBatches(): readonly KeyedBatch<PersistedTab>[];
  /**
   * 恢复还没处理到的原始批次（TASK-3C）。`readLast()` 之后立即登记为
   * `snapshot.tabs` 全集；`restoreTabs` 处理完后剩余条目转入 hints / pending，
   * 这时才清空。
   */
  unclaimedBatch(): KeyedBatch<PersistedTab>;
  /** 恢复报为"未处理"的条目，带来源身份（TASK-3C）。 */
  pendingBatch(): KeyedBatch<PersistedTab>;
  /** 某个工作区已认领但未落盘的 carry（TASK-3C）。 */
  adoptedCarry(workspaceKey: string): readonly UnsavedMark[];
  knownPersistedMarks(workspaceKey: string): readonly UnsavedMark[];
  /**
   * 原子替换某个工作区的内存状态（TASK-3C）：先构造完整快照，再一次性提交。
   * 输入非法时抛异常且**不修改**任何状态；只影响该 key 的批次。
   */
  replaceMarkState(workspaceKey: string, next: MarkMemorySnapshot): void;
  /** Called only after an independently verified consumption write. */
  forgetConsumedMark(workspaceKey: string, mark: UnsavedMark): void;
  /**
   * 恢复是否**仍在进行**（UX-02C-02-R1.2）。
   *
   * 打开流程据此判定"这次打开可以回收本页面上轮遗留的 View"：恢复窗口内，
   * 用户主动打开的正是待恢复文件，它的旧 View 已经没人关了。窗口之外一律不回收。
   *
   * 注意窗口的终点是**报告落地**，不是 `noteInteraction()`：接管打开发生在
   * "用户已经接管、但恢复尚未收手"之间，这段时间必须仍然算恢复中。
   */
  isRestoring(): boolean;
}

/** 在资源树里按相对路径找文件节点（`path` 缺失时退回节点 id 的末段匹配）。 */
export function findNodeByPath(
  nodes: readonly ResourceNodeState[],
  path: string,
): ResourceNodeState | null {
  for (const node of nodes) {
    if (node.kind !== 'folder') {
      const nodePath = node.path ?? node.id;
      if (nodePath === path) return node;
    }
    if (node.children) {
      const hit = findNodeByPath(node.children, path);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * 候选路径合法性：来自持久化记录的路径可能损坏或被改写，合成节点之前
 * 必须先挡掉绝对路径 / 盘符 / 反斜杠 / `..` / 空段 / 控制字符（fail-closed）。
 */
function safePathSegments(path: string): string[] | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > 4096) return null;
  if (path.includes('\0') || path.includes('\\') || path.startsWith('/')) return null;
  if (/^[A-Za-z]:/.test(path)) return null;
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return segments;
}

/**
 * 这一条路径分支是否**已经被完整枚举**（UX-02B-TREE-R1 / R1-01）。
 *
 * 必须检查从根到父目录的每一层，而不只是父层：
 * - 任一层没加载 → 后面可能根本还没被扫描到；
 * - 任一层只取了第一页（`nextCursor !== null`）→ 后续页里可能就有这个文件；
 * - `loading` / `error` 也不算"完整"。
 * 只有每一层都 `ready` 且 `nextCursor === null`，"树里没有"才等价于"磁盘上没有"。
 */
function branchFullyLoaded(levels: TreeLevels, parentSegments: readonly string[]): boolean {
  for (let i = 0; i <= parentSegments.length; i += 1) {
    const dir = parentSegments.slice(0, i).join('/');
    const level = levels[dir];
    if (!level || level.status !== 'ready' || level.nextCursor !== null) return false;
  }
  return true;
}

/** 合成一个"待 Host 裁决"的候选文件节点；它不是磁盘事实，只是打开请求的目标。 */
function candidateNode(path: string, name: string, projectId: string | null): ResourceNodeState {
  const dot = name.lastIndexOf('.');
  const rel = projectId === null ? path : `${projectId}/${path}`;
  return {
    id: `doc:${rel}`,
    name,
    kind: 'file',
    extension: dot > 0 ? name.slice(dot).toLowerCase() : '',
    path,
  };
}

/**
 * UX-02B-TREE-R1：懒加载 + 分页树下"按树找文件"的解析规则。
 *
 * 逐层文件树里，未展开的目录、以及只取了第一页的层，都不在内存里。
 * 把"树里没有"直接判成文件不存在，会把**子目录里的 / 后续页里的**标签
 * 误报成 `file-missing` —— 那是懒加载的假象，不是磁盘事实。
 *
 * 1. 已在已加载层里找到 → 用真实节点；
 * 2. 从根到父目录**每一层都已完整加载**却仍找不到 → 真的不存在，
 *    保留既有 `file-missing` 语义（既有断言依赖它）；
 * 3. 其余情况 → 合成候选节点交给打开链路，由 Host 按真实磁盘判定存在性与授权；
 *    文件缺失走 `open-rejected`，不撒谎、不自动创建。
 *
 * Legacy（`projectId === null`）同样适用：它的层表键是 `''`，与 Multi 一样是懒加载。
 * 完全没有层表时按旧行为处理（旧式全量树 / 尚未开始加载），避免改动既有语义。
 */
export function resolveRestorableNode(
  state: WorkspaceState,
  path: string,
  projectId: string | null,
): ResourceNodeState | null {
  const nodes: readonly ResourceNodeState[] =
    projectId === null ? state.resources : (state.resourcesByProject[projectId] ?? []);
  const found = findNodeByPath(nodes, path);
  if (found) return found;

  const segments = safePathSegments(path);
  if (!segments) return null;

  const levels = state.treeByProject[projectId ?? ''];
  if (!levels) {
    // 没有层表：Legacy 旧式全量树沿用"找不到即不存在"；Multi 本来就是懒加载，
    // 没有层表说明还没扫描过，同样只能交 Host 判定（与 02B-TREE 既有行为一致）。
    return projectId === null ? null : candidateNode(path, segments[segments.length - 1], projectId);
  }
  if (branchFullyLoaded(levels, segments.slice(0, -1))) return null;
  return candidateNode(path, segments[segments.length - 1], projectId);
}

/**
 * 恢复开始时的界面基线（IX-01/IX-02）。
 *
 * 组件会直接 `dispatch({type:'SET_SPLIT_RATIO'})` 而不经过任何"恢复 API"，
 * 所以只靠代次计数抓不住它们。这里改为**逐字段比对**：某个字段在恢复期间被改过，
 * 就认为它属于用户，恢复不得把它改回去。
 */
interface Baseline {
  ui: WorkspaceUiSnapshot;
  panes: Record<PaneId, string | null>;
}

function captureBaseline(state: WorkspaceState): Baseline {
  return {
    ui: {
      navCollapsed: state.navCollapsed,
      navKey: state.navKey,
      treeCollapsed: state.treeCollapsed,
      auxCollapsed: state.auxCollapsed,
      auxTab: state.auxTab,
      layout: state.layout,
      splitRatio: state.splitRatio,
      focusedPane: state.focusedPane,
    },
    panes: {
      primary: state.panes.primary.docId,
      secondary: state.panes.secondary.docId,
    },
  };
}

function emptyReport(overrides: Partial<RestoreReport> = {}): RestoreReport {
  return {
    status: 'empty',
    reason: null,
    workspaceKeyMatched: false,
    uiRestored: false,
    tabsRequested: 0,
    tabsRestored: 0,
    draftsPending: 0,
    skipped: [],
    reclaim: null,
    notice: '',
    ...overrides,
  };
}

/**
 * 回收结果的用户可见措辞（UX-02C-02-R1.3）。
 *
 * 只在"真的有东西没清理掉"时追加：`blocked` 是保护未保存内容的代价，`failed`
 * 是本次没能清理、下次改名/移动可能被 409 拦住的唯一提示。两者都不能静默。
 */
function reclaimNotice(reclaim: ReclaimSummary | null): string[] {
  if (!reclaim) return [];
  const parts: string[] = [];
  if (reclaim.blocked > 0) {
    parts.push(
      `${reclaim.blocked} 个文件仍有未保存内容（已保留，未回收其编辑会话），处理草稿后才能改名/移动`,
    );
  }
  if (reclaim.failed > 0) {
    parts.push(`${reclaim.failed} 个文件的旧编辑会话未能回收，改名/移动可能被暂时拦住`);
  }
  return parts;
}

function buildNotice(report: RestoreReport): string {
  if (report.status === 'empty') return '没有找到可恢复的工作区记录';
  if (report.status === 'interrupted') {
    const parts = ['恢复被中断：原记录已保留'];
    if (report.tabsRestored > 0) parts.push(`本次恢复了 ${report.tabsRestored} 个文件标签`);
    if (report.draftsPending > 0) parts.push(`${report.draftsPending} 个未保存内容未自动恢复`);
    parts.push(...reclaimNotice(report.reclaim));
    return parts.join('；');
  }
  if (report.status === 'ui-only') {
    if (report.reason === 'host-unavailable') {
      return '无法连接本地服务：已恢复界面布局，未恢复文件标签（需要启动 apps/server）';
    }
    if (report.reason === 'workspace-mismatch') {
      return '当前工作区与上次记录不一致（根或项目组合已变化）：仅恢复界面布局，未恢复文件标签';
    }
    return '已保留当前界面，未执行恢复';
  }
  const parts = [`已恢复 ${report.tabsRestored}/${report.tabsRequested} 个文件标签`];
  if (report.skipped.length > 0) parts.push(`${report.skipped.length} 个未能恢复`);
  // DR-04：正文没有持久化，措辞必须诚实——"未自动恢复"而不是"已恢复"
  if (report.draftsPending > 0) {
    parts.push(`${report.draftsPending} 个标签有未保存内容，未自动恢复（正文未持久化）`);
  }
  parts.push(...reclaimNotice(report.reclaim));
  return parts.join('；');
}

const toMark = (tab: PersistedTab): UnsavedMark => ({ projectId: tab.projectId, path: tab.path });
const toTab = (mark: UnsavedMark): PersistedTab => ({
  projectId: mark.projectId,
  path: mark.path,
  mode: 'live',
  hadUnsavedChanges: true,
});

/**
 * 标记身份校验：与持久化层的判据一致。任何一条不合法都**先抛**，
 * 让 `replaceMarkState` 在提交之前失败——绝不半替换。
 */
function normalizeMarks(list: readonly UnsavedMark[]): UnsavedMark[] {
  return list.map((item) => {
    const projectId = item.projectId;
    if (projectId !== null && (
      typeof projectId !== 'string' || projectId.length === 0 || projectId.length > 256
      || projectId.includes('/') || !isSafeRelativePath(projectId)
    )) {
      throw new Error('mark memory: invalid project id');
    }
    if (typeof item.path !== 'string' || !isSafeRelativePath(item.path)) {
      throw new Error('mark memory: invalid path');
    }
    return { projectId, path: item.path };
  });
}

export function createWorkspaceRestorer(deps: RestoreDeps): WorkspaceRestorer {
  let epoch = 0;
  let running: Promise<RestoreReport> | null = null;
  let restoring = false;
  let report: RestoreReport | null = null;
  let hints: PersistedTab[] = [];
  let pending: PersistedTab[] = [];
  /** 原始批次（TASK-3C）：来自 `readLast()` 的快照，`restoreTabs` 完成后才清空。 */
  let unclaimed: PersistedTab[] = [];
  /** 原始批次的来源身份——只能来自 `snapshot.workspaceKey`。 */
  let sourceKey: string | null = null;
  /** 每个工作区一份 `{hints, adoptedCarry}`，整体替换，绝不半更新。 */
  const markMemory = new Map<string, { hints: UnsavedMark[]; adoptedCarry: UnsavedMark[] }>();
  // Per-page, per-key provenance; never label V1-only hints as durable before a verified write.
  const persistedBaseline = new Map<string, UnsavedMark[]>();

  const isCurrent = (token: number): boolean => epoch === token;

  // Same-key seed only. Neither the global pointer nor an old V1 key is an
  // authority to claim another workspace. Carry is retained but not displayed.
  const distinct = (items: readonly UnsavedMark[]): UnsavedMark[] => {
    const seen = new Set<string>();
    return items.filter(item => {
      const id = identityOf(item);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }).map(item => ({ ...item }));
  };
  function seedOwnMarks(connected: ConnectedWorkspace, probeOnly = false) {
    const key = connected.workspaceKey;
    const empty = { hints: [] as UnsavedMark[], adoptedCarry: [] as UnsavedMark[], notice: '' };
    if (deps.marksStorage === undefined || !isWorkspaceKey(key)) return empty;
    const read = readUnsavedMarks(deps.marksStorage, key);
    if (read.kind === 'absent') return empty;
    if (read.kind !== 'present') return {
      ...empty, notice: '独立未保存标记无法确认，恢复提示可能不完整；正文未持久化',
    };
    const projects = new Set(deps.getState().projects.map(p => p.projectId));
    const eligible = (item: UnsavedMark) => connected.workspaceMode === 'legacy'
      ? item.projectId === null
      : item.projectId !== null && (probeOnly || projects.has(item.projectId));
    const visible = distinct(read.marks.filter(eligible));
    const visibleIds = new Set(visible.map(identityOf));
    const carry = distinct([...read.carry, ...read.marks.filter(item => !eligible(item))])
      .filter(item => !visibleIds.has(identityOf(item)));
    // Keep every validated identity until the existing writer retention planner
    // can account for it. No pruning, migration, or storage write here.
    markMemory.set(key, { hints: visible, adoptedCarry: carry });
    persistedBaseline.set(key, distinct([...read.marks, ...read.carry]));
    return { hints: visible, adoptedCarry: carry,
      notice: read.degraded || read.marks.some(item => !eligible(item))
        ? '部分未保存标记暂未展示；正文未持久化' : '' };
  }

  function withSeedNotice(text: string, extra: string): string {
    return extra ? text + '；' + extra : text;
  }

  /**
   * 回收本页面遗留的 View（UX-02C-02-R1.2 / R1.3）。
   *
   * 输入是**本次恢复没有重开**的标签：被接管后没处理完的，加上被跳过的
   * （`open-rejected` / `file-missing` / `project-unavailable` / `unsaved-changes`）。
   * 这些文件的旧 View 不会再有人关，只能在这里清。不做任何判断上的额外承诺：
   * 实现方只关"同页面上轮"的 View，关闭被拒（最后一个脏视图）时如实保留。
   *
   * 返回 `null` 表示"本轮没有尝试"（没注入能力 / 不在 live 模式），与
   * `{failed: N}` 严格区分：后者意味着"试过但没成功"，必须让用户看到。
   */
  async function reclaimAbandoned(
    tabs: readonly PersistedTab[],
  ): Promise<ReclaimSummary | null> {
    if (!deps.reclaimStaleViews || tabs.length === 0) return null;
    // 已经切到 demo：那边的 View 由 switchMode 收回，这里不该再发 live 请求
    if (deps.getMode() !== 'live') return null;
    try {
      return await deps.reclaimStaleViews(tabs);
    } catch {
      // 回收失败不能改写恢复结论，但也不能伪装成"没有需要清理的东西"
      return { closed: 0, blocked: 0, failed: tabs.length };
    }
  }

  /**
   * 阶段 A：界面局部。
   *
   * 逐字段比对基线（IX-01/IX-02）：恢复期间被改过的字段保留用户的值，
   * 其余字段才套用记录——这样"用户拖了一下分屏"不会把布局的其余部分也丢掉，
   * 同时用户的那一次拖动一定不会被迟到恢复改回去。
   */
  function applyUi(
    snapshot: PersistedWorkspaceV1,
    expanded: Record<string, Record<string, boolean>> | null,
    baseline: Baseline,
    token: number,
  ): void {
    const state = deps.getState();
    const recorded = uiRestoreOf(snapshot);
    const pick = <K extends keyof WorkspaceUiSnapshot>(key: K): WorkspaceUiSnapshot[K] =>
      state[key] !== baseline.ui[key] ? state[key] : recorded[key];

    const ui: WorkspaceUiSnapshot = {
      navCollapsed: pick('navCollapsed'),
      navKey: pick('navKey') as NavKey,
      treeCollapsed: pick('treeCollapsed'),
      auxCollapsed: pick('auxCollapsed'),
      auxTab: pick('auxTab'),
      layout: pick('layout') as LayoutMode,
      splitRatio: pick('splitRatio'),
      focusedPane: pick('focusedPane') as PaneId,
    };

    deps.dispatch({
      type: 'HYDRATE_UI',
      ui,
      ...(expanded ? { expandedByProject: expanded } : {}),
    });

    const active = snapshot.activeProjectId;
    if (!active) return;
    /**
     * 当前项目用**代次**判定，而不是基线比对（与界面字段不同）：
     * 连接 Host 本身就会按 `SET_PROJECTS` 选中第一个 READY 项目，那个"默认值"不是
     * 用户的选择，拿它跟恢复前的 null 比较会把正常恢复误判成"用户改过"。
     * 项目切换在 Provider 里一定经过 `switchProject`（会 `noteInteraction()`），
     * 所以代次足以区分。
     */
    if (!isCurrent(token)) return;
    if (deps.getState().projects.some((project) => project.projectId === active)) {
      deps.dispatch({ type: 'SET_ACTIVE_PROJECT', projectId: active });
    }
  }

  function expandedFromState(snapshot: PersistedWorkspaceV1): Record<string, Record<string, boolean>> | null {
    const state = deps.getState();
    const out: Record<string, Record<string, boolean>> = {};
    for (const [projectId, entries] of Object.entries(snapshot.expandedByProject)) {
      // 项目已经不存在：它的展开状态没有意义，直接丢弃
      if (!state.projects.some((project) => project.projectId === projectId)) continue;
      const nodes = state.resourcesByProject[projectId] ?? [];
      out[projectId] = pruneExpanded(entries, folderIdsOf(nodes));
    }
    return Object.keys(out).length > 0 ? out : null;
  }

  interface RestoredTab {
    index: number;
    docId: string;
    dirty: boolean;
  }

  interface TabOutcome {
    restored: RestoredTab[];
    skipped: RestoreSkip[];
    draftsPending: number;
    hints: PersistedTab[];
    pending: PersistedTab[];
    /**
     * 本次**没有**重开的标签（= 记录里有、界面里没有）。
     *
     * `pending` 只回答"还没轮到/没处理成功，要结转进下一次写入"这个存储语义；
     * 回收 View 关心的是另一个集合：只要这个文件没被重开，它上轮的 View 就是
     * 孤儿——包括那些被判定为 `file-missing` / `open-rejected` /
     * `project-unavailable` / `unsaved-changes` 而跳过的情况（R1.3-01）。
     */
    abandoned: PersistedTab[];
    interrupted: boolean;
  }

  /** 阶段 C：逐个核对并后台重建标签。单个失败只记录，不中断。 */
  async function restoreTabs(snapshot: PersistedWorkspaceV1, token: number): Promise<TabOutcome> {
    const restored: RestoredTab[] = [];
    const skipped: RestoreSkip[] = [];
    const hintList: PersistedTab[] = [];
    /** 真正登记成标签的下标；其余下标（含跳过与未处理）都属于"没重开"。 */
    const restoredIndex = new Set<number>();
    const abandonedOf = (): PersistedTab[] =>
      snapshot.tabs.filter((_, index) => !restoredIndex.has(index));
    let draftsPending = 0;

    for (const [index, tab] of snapshot.tabs.entries()) {
      // 用户接管 / 模式被切走：**剩下的都没处理**，交给调用方结转（AS-05）
      if (!isCurrent(token) || deps.getMode() !== 'live') {
        const remaining = snapshot.tabs.slice(index);
        for (const rest of remaining) {
          skipped.push({
            projectId: rest.projectId,
            path: rest.path,
            reason: isCurrent(token) ? 'mode-changed' : 'interrupted',
          });
        }
        return {
          restored,
          skipped,
          draftsPending,
          hints: hintList,
          pending: [...remaining],
          abandoned: abandonedOf(),
          interrupted: true,
        };
      }

      // DR-01：有未确认内容就不自动重开。正文不在存储里，重开只能得到磁盘内容，
      // 把它当成普通 CLEAN 标签展示等于对用户撒谎。
      if (tab.hadUnsavedChanges) {
        skipped.push({ projectId: tab.projectId, path: tab.path, reason: 'unsaved-changes' });
        draftsPending += 1;
        hintList.push({ ...tab });
        continue;
      }

      const state = deps.getState();
      const project =
        tab.projectId === null
          ? undefined
          : state.projects.find((item) => item.projectId === tab.projectId);

      // Legacy 记录（projectId 为 null）只在 Legacy 工作区里成立
      if (tab.projectId !== null && !project) {
        skipped.push({ projectId: tab.projectId, path: tab.path, reason: 'project-missing' });
        continue;
      }
      if (project && project.status !== 'READY') {
        // 不可用项目不读盘、不建会话、不虚构项目记录
        skipped.push({ projectId: tab.projectId, path: tab.path, reason: 'project-unavailable' });
        continue;
      }

      const node = resolveRestorableNode(state, tab.path, tab.projectId);
      if (!node) {
        // 文件确实不在（或该层已完整加载却没有它）：不自动创建、不回退到别的项目
        skipped.push({ projectId: tab.projectId, path: tab.path, reason: 'file-missing' });
        continue;
      }

      const outcome = await deps.openInBackground(node, tab.projectId);

      // 打开期间被接管：这条已经登记成标签就算恢复成功，否则记为未处理
      if (!isCurrent(token) || deps.getMode() !== 'live') {
        const latest = deps.getState().tabs.find((item) => item.docId === outcome.docId);
        if (outcome.ok && latest) {
          restored.push({ index, docId: outcome.docId, dirty: latest.dirty });
          restoredIndex.add(index);
        } else {
          skipped.push({
            projectId: tab.projectId,
            path: tab.path,
            reason: isCurrent(token) ? 'mode-changed' : 'interrupted',
          });
        }
        const remaining = snapshot.tabs.slice(index + 1);
        for (const rest of remaining) {
          skipped.push({
            projectId: rest.projectId,
            path: rest.path,
            reason: isCurrent(token) ? 'mode-changed' : 'interrupted',
          });
        }
        return {
          restored,
          skipped,
          draftsPending,
          hints: hintList,
          pending: [...(outcome.ok && latest ? [] : [tab]), ...remaining],
          abandoned: abandonedOf(),
          interrupted: true,
        };
      }

      if (!outcome.ok) {
        skipped.push({
          projectId: tab.projectId,
          path: tab.path,
          reason: 'open-rejected',
          errorCode: outcome.errorCode,
        });
        continue;
      }

      const dirty = deps.getState().tabs.find((item) => item.docId === outcome.docId)?.dirty ?? false;
      restored.push({ index, docId: outcome.docId, dirty });
      restoredIndex.add(index);
    }

    return {
      restored,
      skipped,
      draftsPending,
      hints: hintList,
      pending: [],
      abandoned: abandonedOf(),
      interrupted: false,
    };
  }

  /**
   * 阶段 C 收尾：把窗格指回原来的位置。
   *
   * 只对"用户没动过"的窗格生效（IX-02）：用户在恢复期间把某个窗格指向了别的文档，
   * 恢复既不能覆盖它，也不能把焦点抢回去。
   */
  async function applyPanes(
    snapshot: PersistedWorkspaceV1,
    result: TabOutcome,
    token: number,
    baseline: Baseline,
  ): Promise<void> {
    if (!isCurrent(token)) return;
    if (deps.getMode() !== 'live') return;
    const state = deps.getState();
    if (state.workspaceKey !== snapshot.workspaceKey) return;

    const docOf = (pane: PersistedPane): string | null =>
      pane.tabIndex === null
        ? null
        : result.restored.find((item) => item.index === pane.tabIndex)?.docId ?? null;

    const primaryDocId = docOf(snapshot.panes.primary);
    if (state.panes.primary.docId === baseline.panes.primary) {
      deps.dispatch({
        type: 'SET_PANE_TAB',
        pane: 'primary',
        docId: primaryDocId,
        mode: snapshot.panes.primary.mode,
      });
    }

    /*
     * secondary 的记录在**单视图**快照里也可能是非空的（B2-R2）。
     *
     * 那是用户在合并前留在右窗格的东西：`mergePane` 只是把 Pane 从布局里拿掉，
     * `panes.secondary` 仍然记着它。既然 V1 已经把它写下来了，恢复就该把它放回
     * **休眠组**（不可见、拿不到焦点，但重新分屏时原样回来），而不是悄悄丢弃。
     * 不新增任何持久化字段——用的就是既有 `panes.secondary`。
     *
     * 单视图下两个槽指向**同一份文档**是合法状态，不是脏数据（REVIEW-FIX2 / FIX2-02）。
     * 上一版曾按"单视图 + 同文档 = 修复前的重复记录"把这个槽丢掉，那个推断站不住：
     *
     * - 两个不同的组本来就能同时打开同一份 Live 文档（一条 DocTab、各自独立的 Host View）；
     * - 用户收起第二格后，那个组变成休眠组，`panes.secondary` 记的就是它——文档与第一格
     *   相同，但组、实例、展示模式都不同；
     * - V1 里只有 `tabIndex` 与 `mode`，**没有任何字段**能区分"历史错误映射"与"合法的
     *   同文档休眠组"。判断不了就不能丢：丢掉第二槽等于把用户的两格状态压成一格。
     *
     * 所以这里照字面恢复。休眠组的实例允许是 pending（`hostViewId: null`）——它不能
     * 复用可见组已经占用的 Host View，真正要显示/编辑时由生产绑定动作
     * `openInGroup` 去开；写入端"两槽必须是两个不同的组"的修复（FIX-01）保持不动，
     * 因此以后不会再写出那种把同一组写两遍的记录。
     */
    const secondaryDocId = docOf(snapshot.panes.secondary);
    const splitLayout = snapshot.ui.layout === 'vertical';
    if (
      secondaryDocId !== null &&
      deps.getState().panes.secondary.docId === baseline.panes.secondary
    ) {
      /*
       * 两个窗格看同一份文档时，第二格必须有自己的 Host View：先让 Host 真开一个，
       * 再落状态。开不出来（或未注入）就退化为 `SET_PANE_TAB`——那一格只有实例、
       * 没有独立视图，但界面与文档状态都正确。
       */
      const needsSecondView = splitLayout && secondaryDocId === primaryDocId;
      const opened =
        needsSecondView && deps.openViewInGroup
          ? await deps.openViewInGroup(secondaryDocId, SECONDARY_GROUP_ID, {
              isCurrent: () =>
                isCurrent(token) && deps.getState().workspaceKey === snapshot.workspaceKey,
            })
          : false;
      if (isCurrent(token) && deps.getState().workspaceKey === snapshot.workspaceKey) {
        if (opened) {
          deps.dispatch({ type: 'SET_PANE_MODE', pane: 'secondary', mode: snapshot.panes.secondary.mode });
        } else {
          deps.dispatch({
            type: 'SET_PANE_TAB',
            pane: 'secondary',
            docId: secondaryDocId,
            mode: snapshot.panes.secondary.mode,
          });
        }
      }
    }
    // 焦点已由 HYDRATE_UI 处理（且同样做了逐字段比对），这里不再单独抢焦点。
  }

  /** 终态：交出写入门禁 + 通知调用方。每个返回路径都必须走这里。 */
  function settle(next: RestoreReport, outcome: 'release' | 'seal'): RestoreReport {
    if (outcome === 'release') deps.gate?.release();
    else deps.gate?.seal();
    deps.onSettled?.(next);
    return next;
  }

  async function run(): Promise<RestoreReport> {
    const snapshot = deps.store.readLast();
    if (!snapshot) {
      const empty = emptyReport({ reason: 'no-snapshot' });
      // Pointer is only a hint to probe; it never supplies workspace identity.
      // No layout, mode switch, file request, gate transition or autosave.
      if (!deps.probeIdentity || deps.marksStorage === undefined) return { ...empty, notice: '' };
      const pointer = readPointer(deps.marksStorage);
      if (pointer.kind !== 'present') return { ...empty, notice: '' };
      const token = epoch, mode = deps.getMode();
      let connected: ConnectedWorkspace | null = null;
      try { connected = await deps.probeIdentity(); } catch { /* no verified identity */ }
      if (!isCurrent(token) || deps.getMode() !== mode || !connected
          || connected.workspaceKey !== pointer.workspaceKey) return { ...empty, notice: '' };
      const current = readPointer(deps.marksStorage);
      if (current.kind !== 'present' || current.raw !== pointer.raw) return { ...empty, notice: '' };
      const seed = seedOwnMarks(connected, true);
      sourceKey = connected.workspaceKey;
      const text = seed.hints.length > 0
        ? `${seed.hints.length} 个文件曾有未保存修改（正文未持久化，未自动恢复）` : '';
      const notice = [text, seed.notice].filter(Boolean).join('；');
      if (notice) deps.dispatch({ type: 'NOTICE', message: notice });
      return { ...empty, notice };
    }

    /*
     * TASK-3C：原始批次在**读到快照的这一拍**就登记，身份取快照自己的 key。
     * 只有 `restoreTabs` 真正处理完之后才清空（见下方），
     * 之前任何一次提前返回（Host 不可用 / workspace mismatch / 用户接管）都保持原样。
     */
    sourceKey = snapshot.workspaceKey;
    unclaimed = snapshot.tabs.slice();

    const token = epoch;
    const baseline = captureBaseline(deps.getState());
    // AS-01/AS-02：门禁必须在**第一个 await 之前**合上，否则第一次状态变化就能写盘
    deps.gate?.hold();

    let connected: ConnectedWorkspace | null = null;
    try {
      connected = await deps.connectLive(() => !isCurrent(token)).catch(() => null);
    } catch {
      connected = null;
    }

    // 用户接管（切模式、开别的文件）：不套用任何恢复结果，记录保持原样（AS-03/IX-03）
    if (!isCurrent(token)) {
      hints = [];
      pending = snapshot.tabs.slice();
      // 一个标签都没重开：全部旧 View 都是孤儿，必须在这里回收
      const reclaim = await reclaimAbandoned(pending);
      const interrupted = emptyReport({
        status: 'interrupted',
        reason: 'superseded',
        tabsRequested: snapshot.tabs.length,
        reclaim,
        skipped: snapshot.tabs.map((tab) => ({
          projectId: tab.projectId,
          path: tab.path,
          reason: 'interrupted' as const,
        })),
      });
      return settle({ ...interrupted, notice: buildNotice(interrupted) }, 'seal');
    }

    if (!connected || deps.getMode() !== 'live') {
      applyUi(snapshot, null, baseline, token);
      const uiOnly = emptyReport({
        status: 'ui-only',
        reason: 'host-unavailable',
        uiRestored: true,
        tabsRequested: snapshot.tabs.length,
      });
      const next = { ...uiOnly, notice: buildNotice(uiOnly) };
      deps.dispatch({ type: 'NOTICE', message: next.notice });
      return settle(next, 'release');
    }

    const matched =
      connected.workspaceKey !== null && connected.workspaceKey === snapshot.workspaceKey;
    applyUi(snapshot, matched ? expandedFromState(snapshot) : null, baseline, token);

    const seed = seedOwnMarks(connected);
    if (!matched) {
      // fail-closed：文件标签一律不恢复，只保留界面
      const uiOnly = emptyReport({
        status: 'ui-only',
        reason: 'workspace-mismatch',
        uiRestored: true,
        tabsRequested: snapshot.tabs.length,
      });
      const ownNotice = seed.hints.length > 0
        ? `当前工作区另有 ${seed.hints.length} 个文件曾有未保存修改（正文未持久化，未自动恢复）` : '';
      const next = { ...uiOnly, notice: withSeedNotice(withSeedNotice(buildNotice(uiOnly), ownNotice), seed.notice) };
      deps.dispatch({ type: 'NOTICE', message: next.notice });
      return settle(next, 'release');
    }

    // Preserve original indices for panes. Independent marks only turn clean
    // flags into conservative hints, never into new file-open authority.
    const originalIds = new Set(snapshot.tabs.map(tab => identityOf(toMark(tab))));
    const seedIds = new Set(seed.hints.map(identityOf));
    const effective: PersistedWorkspaceV1 = {
      ...snapshot,
      tabs: [
        ...snapshot.tabs.map(tab => seedIds.has(identityOf(toMark(tab))) ? { ...tab, hadUnsavedChanges: true } : tab),
        ...seed.hints.filter(mark => !originalIds.has(identityOf(mark))).map(toTab),
      ],
    };
    unclaimed = effective.tabs.slice();
    const result = await restoreTabs(effective, token);
    // A mark-only identity was never a V1 tab; do not reclaim its Host View.
    const abandoned = result.abandoned.filter(tab => originalIds.has(identityOf(toMark(tab))));
    hints = result.hints;
    pending = result.pending;
    /*
     * TASK-3C：`restoreTabs` 已经逐条处理完，剩余条目分别落在 hints（有未确认内容）
     * 与 pending（被中断还没处理）。原始批次到此终结——**只有这里**能清空它。
     * 内存状态以快照 key 播种，后续由 Writer 的原子收敛替换。
     */
    unclaimed = [];
    markMemory.set(snapshot.workspaceKey, { hints: distinct([...seed.hints, ...hints.map(toMark)]), adoptedCarry: seed.adoptedCarry });

    if (result.interrupted || !isCurrent(token) || deps.getMode() !== 'live') {
      /**
       * 接管前没处理完的标签 + 之前就跳过的标签：恢复都不会再重开它们，
       * 旧 View 在这里一次性回收（刚被用户接管打开的那个由打开路径自己回收，
       * 且它的新 View 在 keep 列表里）。
       */
      const reclaim = await reclaimAbandoned(abandoned);
      const interrupted = emptyReport({
        status: 'interrupted',
        reason: 'superseded',
        workspaceKeyMatched: true,
        uiRestored: true,
        tabsRequested: effective.tabs.length,
        tabsRestored: result.restored.length,
        draftsPending: result.draftsPending,
        skipped: result.skipped,
        reclaim,
      });
      const next = { ...interrupted, notice: withSeedNotice(buildNotice(interrupted), seed.notice) };
      deps.dispatch({ type: 'NOTICE', message: next.notice });
      return settle(next, 'seal');
    }

    await applyPanes(snapshot, result, token, baseline);

    /**
     * 恢复成功也要清理"没能重开"的那些（UX-02C-02-R1.3）。
     *
     * 以前只有"被接管"才回收，于是 `file-missing` / `open-rejected` /
     * `project-unavailable` / `unsaved-changes` 的旧 View 一直留着：等项目或
     * 文件恢复可用、用户去改名时才发现 409，而这时已经没有任何路径能关掉它。
     *
     * 放在 applyPanes 之后、报告落地之前：界面照旧在同一拍落定（不因为清理
     * 遗留会话而延后），而提示里一定带上 `blocked` / `failed` 的真实数字。
     */
    const reclaim = await reclaimAbandoned(abandoned);

    const restoredReport = emptyReport({
      status: 'restored',
      reason: null,
      workspaceKeyMatched: true,
      uiRestored: true,
      tabsRequested: effective.tabs.length,
      tabsRestored: result.restored.length,
      draftsPending: result.draftsPending,
      skipped: result.skipped,
      reclaim,
    });
    const next = { ...restoredReport, notice: withSeedNotice(buildNotice(restoredReport), seed.notice) };
    deps.dispatch({ type: 'NOTICE', message: next.notice });
    return settle(next, 'release');
  }

  return {
    restore() {
      if (running) return running;
      if (report) return Promise.resolve(report);
      restoring = true;
      running = run().then(
        (value) => {
          report = value;
          restoring = false;
          return value;
        },
        (err: unknown) => {
          // 恢复流程本身不应该抛：真抛了也必须退出"恢复中"，否则打开流程会一直
          // 以为自己在恢复窗口内、继续回收旧 View（比失败本身更危险）。
          restoring = false;
          throw err;
        },
      );
      return running;
    },
    noteInteraction() {
      epoch += 1;
    },
    lastReport() {
      return report;
    },
    unsavedHints() {
      // 写入即真相：内存状态播种后以它为准（未播种时退回恢复期收集的提示）
      const memory = sourceKey === null ? undefined : markMemory.get(sourceKey);
      return memory ? memory.hints.map(toTab) : hints;
    },
    pendingTabs() {
      return pending;
    },
    hintBatches() {
      const out: KeyedBatch<PersistedTab>[] = [];
      for (const [key, memory] of markMemory) {
        if (memory.hints.length === 0) continue;
        out.push({ workspaceKey: key, tabs: memory.hints.map(toTab) });
      }
      return out;
    },
    unclaimedBatch() {
      return { workspaceKey: sourceKey, tabs: unclaimed };
    },
    pendingBatch() {
      return { workspaceKey: sourceKey, tabs: pending };
    },
    adoptedCarry(workspaceKey: string) {
      const memory = markMemory.get(workspaceKey);
      return memory ? memory.adoptedCarry.map((item) => ({ ...item })) : [];
    },
    knownPersistedMarks(workspaceKey) {
      return (persistedBaseline.get(workspaceKey) ?? []).map(mark => ({ ...mark }));
    },
    replaceMarkState(workspaceKey: string, next: MarkMemorySnapshot) {
      if (!isWorkspaceKey(workspaceKey)) throw new Error('mark memory: invalid workspace key');
      // 先完整构造（任一身份非法都会在这里抛），再一次性提交
      const hintsNext = normalizeMarks(next.hints);
      const carryNext = normalizeMarks(next.adoptedCarry);
      const retired = new Set(normalizeMarks(next.retiredHistorical ?? []).map(identityOf));
      const durable = distinct([...hintsNext, ...carryNext]);
      // Retire only old metadata flags, never file bodies or layout identities.
      // This is reached only after a verified record write, never on a refused plan.
      const keep = (mark: UnsavedMark) => !retired.has(identityOf(mark));
      const clear = (tab: PersistedTab) => keep(tab) ? tab : { ...tab, hadUnsavedChanges: false };
      const nextHints = sourceKey === workspaceKey ? hints.filter(keep) : hints;
      const nextPending = sourceKey === workspaceKey ? pending.map(clear) : pending;
      const nextUnclaimed = sourceKey === workspaceKey ? unclaimed.map(clear) : unclaimed;
      markMemory.set(workspaceKey, { hints: hintsNext, adoptedCarry: carryNext });
      persistedBaseline.set(workspaceKey, durable);
      hints = nextHints;
      pending = nextPending;
      unclaimed = nextUnclaimed;
    },
    forgetConsumedMark(workspaceKey, mark) {
      if (!isWorkspaceKey(workspaceKey)) return;
      const id = identityOf(mark);
      const keep = (item: UnsavedMark) => identityOf(item) !== id;
      const memory = markMemory.get(workspaceKey);
      if (memory) markMemory.set(workspaceKey, {
        hints: memory.hints.filter(keep), adoptedCarry: memory.adoptedCarry.filter(keep),
      });
      if (sourceKey === workspaceKey) {
        hints = hints.filter(keep);
        // Preserve layout/pending identities; only the confirmed dirty hint is consumed.
        const clear = (tab: PersistedTab) => keep(tab) ? tab : { ...tab, hadUnsavedChanges: false };
        unclaimed = unclaimed.map(clear);
        pending = pending.map(clear);
      }
    },
    isRestoring() {
      return restoring;
    },
  };
}
