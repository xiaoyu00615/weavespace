/**
 * DR01 · 独立未保存标记通道 —— 计划层（TASK-2）
 *
 * 边界（必须保持）：
 * - **纯函数 + 纯数据**：不碰 localStorage / React / DOM / Provider / Host，
 *   不读不写任何 `StorageLike`（唯一例外是 `measureMarksLength` 复用 `buildRecord` 做字节测量，
 *   它只序列化，不写盘）。
 * - 所有输入都是普通对象；restorer 侧通过 `MarkHintPort` 端口注入，本轮不修改真实 restorer。
 * - 不实现迁移调度、不删除来源、不做消费/清理、不接入 autosave。
 *
 * 与 R7 设计文档的差异（TASK-2 / TASK-2-R1 授权范围内，均已在交付报告中列出）：
 * - `partitionMarks` 增加 `deferred` 桶：项目成员未知时**既不展示也不判为已移除**，
 *   `planMarkSet` 遇到 `deferred` 直接拒绝规划（避免生成可执行的破坏性空计划）。
 * - `collectMarkSources` 的 hints 端口允许可选 `mode` 字段：R7 伪代码对 `UnsavedMark`
 *   读 `h.mode`（该类型没有这个字段），这里把 `mode?: 'live' | 'demo'` 显式写进输入类型。
 * - `MarkPlan` 额外携带 `refused` / `tooLarge` / 收缩所需的**进程内**字段
 *   （`protectedIds` / `shrinkOrder` / `overflowIds` / `modeMismatchIds`）；
 *   它们与 `retentionInput` 一样**绝不序列化**。
 *
 * TASK-2-R1 四项收敛：
 * - R1-01 预算前全局去重：dirty 身份先占位，historical 与回流 carry 先排除这些身份再算预算。
 * - R1-02 来源身份独立绑定：hints / unclaimed / pending 各自携带 `workspaceKey`（`KeyedBatch`），
 *   null / 非法 / 不匹配的批次一律不认领，pending 不再借用 unclaimed 的身份。
 * - R1-03 拒绝计划不可写：`toMarksPayload` 返回可辨识联合，`refused !== null` 永不产生载荷。
 * - R1-04 收缩计数按唯一身份稳定（溢出不因后续未保留而减少），并修正 `degraded` 长度口径。
 */
import type { WorkspaceMode } from '../client/client-api.ts';
import {
  MAX_ID_LENGTH,
  MAX_TABS,
  hasUnconfirmedEdits,
  isSafeRelativePath,
  isWorkspaceKey,
  type PersistedWorkspaceV1,
} from './workspace-persistence.ts';
import {
  MAX_CARRY,
  MAX_HINTS,
  MAX_MARKS,
  MARKS_VERSION,
  MAX_MARKS_LENGTH,
  identityOf,
  type MarksPayload,
  type UnsavedMark,
} from './unsaved-marks.ts';

/** 与 `buildRecord` 的 `savedAt` 等长（24 字符）的固定时间戳，只用于长度测量。 */
const FIXED_SAVED_AT = '2026-01-01T00:00:00.000Z';

// ---------------------------------------------------------------------------
// 校验小工具（与 TASK-1 的读取侧判据保持一致，只复用常量与规则）
// ---------------------------------------------------------------------------

function isValidProjectId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_ID_LENGTH
    && !value.includes('/')
    && isSafeRelativePath(value);
}

function isValidMark(mark: UnsavedMark): boolean {
  return (mark.projectId === null || isValidProjectId(mark.projectId))
    && isSafeRelativePath(mark.path);
}

function copyMark(mark: UnsavedMark): UnsavedMark {
  return { projectId: mark.projectId === null ? null : mark.projectId, path: mark.path };
}

/** 按真实文档身份去重；保留先出现的那一份（顺序稳定）。 */
function dedupe(list: readonly UnsavedMark[]): UnsavedMark[] {
  const seen = new Set<string>();
  const out: UnsavedMark[] = [];
  for (const item of list) {
    const id = identityOf(item);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(copyMark(item));
  }
  return out;
}

function idsOf(list: readonly UnsavedMark[]): string[] {
  return list.map(identityOf);
}

// ---------------------------------------------------------------------------
// TASK-2A：标记来源收集
// ---------------------------------------------------------------------------

/** 运行期标签的最小形状（只取计划层需要的字段）。 */
export interface PlanTabLike {
  mode: 'live' | 'demo';
  projectId: string | null;
  path: string;
  dirty?: boolean;
  saving?: boolean;
  documentState?: string;
  /** 只有 unclaimed / pending 批次读这个字段：**pending 不等于 dirty**。 */
  hadUnsavedChanges?: boolean;
}

/** 内存提示：`UnsavedMark` 之上允许携带 `mode`，用于排除误入的 demo 条目。 */
export interface PlanHintLike extends UnsavedMark {
  readonly mode?: 'live' | 'demo';
}

/**
 * 带来源身份的批次（TASK-2-R1 §R1-02）。
 * `workspaceKey` 为 null / 非法 = **来源身份不可核验**，一律不得认领。
 */
export interface KeyedBatch<TTab = PlanTabLike> {
  workspaceKey: string | null;
  tabs: readonly TTab[];
}

/** restorer 侧端口（纯数据进出）。本轮不修改真实 restorer。 */
export interface MarkHintPort {
  /** 历史 hints：**按来源工作区分组**，未绑定身份的批次不认领。 */
  unsavedHints(): readonly KeyedBatch<PlanHintLike>[];
  unclaimedBatch(): KeyedBatch;
  /** 待处理批次：**独立身份**，不借用 unclaimed / hints 的 key。 */
  pendingBatch(): KeyedBatch;
}

export interface PlanStateLike {
  workspaceKey: string | null;
  tabs: readonly PlanTabLike[];
}

export interface MarkSources {
  /** 优先级 1：当前真正脏的 Live 标签。永远完整，不参与任何预算。 */
  readonly dirty: UnsavedMark[];
  /** 优先级 2–4：hints → 绑定本 key 的 unclaimed → 绑定本 key 的 dirty pending。 */
  readonly historical: UnsavedMark[];
  readonly counts: { dirty: number; hints: number; unclaimed: number; pending: number };
}

/**
 * 如实收集、分类，**一条都不截断**（预算归 `planMarkSet`）。
 *
 * 来源身份（TASK-2-R1 §R1-02）：hints / unclaimed / pending **各自**携带工作区身份，
 * 只有"身份合法且等于当前 workspaceKey"的批次才认领；未绑定身份（null）的批次
 * 不得被默认当成当前工作区，`null === null` 也绝不认领。
 */
export function collectMarkSources(state: PlanStateLike, port: MarkHintPort): MarkSources {
  const seen = new Set<string>();
  const take = (out: UnsavedMark[], projectId: string | null, path: unknown): boolean => {
    if (!isSafeRelativePath(path)) return false;
    if (projectId !== null && !isValidProjectId(projectId)) return false;
    const mark: UnsavedMark = { projectId, path };
    const id = identityOf(mark);
    if (seen.has(id)) return false;
    seen.add(id);
    out.push(mark);
    return true;
  };

  const dirty: UnsavedMark[] = [];
  for (const tab of state.tabs) {
    if (tab.mode !== 'live') continue;
    if (!hasUnconfirmedEdits({ dirty: tab.dirty === true, saving: tab.saving, documentState: tab.documentState })) continue;
    take(dirty, tab.projectId, tab.path);
  }

  const ownKey = isWorkspaceKey(state.workspaceKey) ? state.workspaceKey : null;
  /** 只有批次身份可核验且与当前 key 相同才认领。 */
  const owns = (batch: KeyedBatch<unknown>): boolean =>
    ownKey !== null
    && isWorkspaceKey(batch.workspaceKey)
    && batch.workspaceKey === ownKey;

  const historical: UnsavedMark[] = [];
  let hints = 0;
  for (const batch of port.unsavedHints()) {
    if (!owns(batch)) continue;
    for (const hint of batch.tabs) {
      if (hint.mode === 'demo') continue;
      if (take(historical, hint.projectId, hint.path)) hints += 1;
    }
  }

  let unclaimed = 0;
  const unclaimedBatch = port.unclaimedBatch();
  if (owns(unclaimedBatch)) {
    for (const tab of unclaimedBatch.tabs) {
      if (tab.mode !== 'live' || tab.hadUnsavedChanges !== true) continue;
      if (take(historical, tab.projectId, tab.path)) unclaimed += 1;
    }
  }

  let pending = 0;
  const pendingBatch = port.pendingBatch();
  if (owns(pendingBatch)) {
    for (const tab of pendingBatch.tabs) {
      if (tab.mode !== 'live' || tab.hadUnsavedChanges !== true) continue;
      if (take(historical, tab.projectId, tab.path)) pending += 1;
    }
  }

  return { dirty, historical, counts: { dirty: dirty.length, hints, unclaimed, pending } };
}

// ---------------------------------------------------------------------------
// TASK-2B：模式分流
// ---------------------------------------------------------------------------

/**
 * 项目成员集合的可信度。**只有 trusted 才允许**"项目不在集合中 ⇒ 已移除"。
 * 加载中 / 读取失败 / 不完整一律是 unknown。
 */
export type AliveProjects =
  | { kind: 'trusted'; ids: ReadonlySet<string> }
  | { kind: 'unknown'; reason: 'loading' | 'unavailable' | 'incomplete' };

export interface MarksSplit {
  eligible: UnsavedMark[];
  mismatch: UnsavedMark[];
  drop: UnsavedMark[];
  /** 身份可信但**无法判定**是否已移除（项目成员未知）→ 延后，不展示、不丢弃。 */
  deferred: UnsavedMark[];
}

export function partitionMarks(
  pool: readonly UnsavedMark[],
  mode: WorkspaceMode,
  alive: AliveProjects,
): MarksSplit {
  const eligible: UnsavedMark[] = [];
  const mismatch: UnsavedMark[] = [];
  const drop: UnsavedMark[] = [];
  const deferred: UnsavedMark[] = [];

  for (const item of pool) {
    const mark = copyMark(item);
    if (!isValidMark(mark)) {
      drop.push(mark);
      continue;
    }
    if (mode === 'legacy') {
      if (mark.projectId === null) {
        eligible.push(mark);
        continue;
      }
      // 项目条目在 Legacy 下不展示；只有可信成员集合才能判"已移除"
      if (alive.kind === 'trusted' && !alive.ids.has(mark.projectId)) drop.push(mark);
      else mismatch.push(mark);
      continue;
    }
    // multi
    if (mark.projectId === null) {
      mismatch.push(mark);
      continue;
    }
    if (alive.kind === 'trusted') {
      if (alive.ids.has(mark.projectId)) eligible.push(mark);
      else drop.push(mark);
    } else {
      deferred.push(mark);
    }
  }

  return { eligible, mismatch, drop, deferred };
}

// ---------------------------------------------------------------------------
// TASK-2D：保留账
// ---------------------------------------------------------------------------

/** 一条输入条目的去向（R6-01）：三类必须能分别数出来。 */
export interface MarkRetention {
  /** 进了 marks 或 carry —— 有落盘副本。 */
  retained: number;
  /** 按策略丢弃（项目已移除 / 路径或身份非法）——**不算丢**。 */
  droppedByPolicy: number;
  /** 既没进 marks/carry，也不在 drop 桶 —— **真的没有副本**。 */
  lost: number;
  /** lost === 0。决定"来源能不能删"的唯一判据。 */
  complete: boolean;
}

/**
 * 逐条归类：输入里每一条要么在 marks/carry（retained），要么在 drop（byPolicy），要么 lost。
 * 计数按**唯一身份**进行，重复条目不会虚增 `retained`。
 */
export function accountRetention(args: {
  input: readonly UnsavedMark[];
  marks: readonly UnsavedMark[];
  carry: readonly UnsavedMark[];
  droppedByPolicy: readonly UnsavedMark[];
}): MarkRetention {
  const kept = new Set([...idsOf(args.marks), ...idsOf(args.carry)]);
  const dropped = new Set(idsOf(args.droppedByPolicy));
  const seen = new Set<string>();
  let retained = 0;
  let byPolicy = 0;
  let lost = 0;
  for (const item of args.input) {
    const id = identityOf(item);
    if (seen.has(id)) continue;
    seen.add(id);
    if (kept.has(id)) retained += 1;
    else if (dropped.has(id)) byPolicy += 1;
    else lost += 1;
  }
  return { retained, droppedByPolicy: byPolicy, lost, complete: lost === 0 };
}

// ---------------------------------------------------------------------------
// TASK-2C：集合规划（预算、去重、保留账）
// ---------------------------------------------------------------------------

export interface PlanCounts {
  /** 进入 marks 的脏标签。 */
  dirty: number;
  /** 进入 marks 的历史提示。 */
  historicalIn: number;
  /** 超出 MAX_HINTS / 预算的历史提示（进 carry）。 */
  historicalOverflow: number;
  carried: number;
  /** 本轮来源里没能显示的条目（历史溢出 + 本轮模式不匹配）。 */
  notDisplayed: number;
  /** 连 carry 都没进（= retention.lost）。 */
  notRetained: number;
}

export type PlanRefusal = 'alive-unknown' | 'invalid-mode';

export interface MarkPlan {
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  /** 展示降级：`historicalOverflow > 0 || notRetained > 0`。模式不匹配不计入。 */
  presentationDegraded: boolean;
  retention: MarkRetention;
  /** 进程内输入快照（不序列化）：供 `fitToBudget` 收缩后重新结算。 */
  retentionInput: { candidates: UnsavedMark[]; droppedByPolicy: UnsavedMark[] };
  counts: PlanCounts;
  /** 非 null 时计划不可执行（marks/carry 恒为空，retention 记满 lost）。 */
  refused: PlanRefusal | null;
  /** 收缩后仍超序列化上限。 */
  tooLarge: boolean;

  // ---- 以下为进程内字段，**绝不序列化** ----
  /** 脏标签身份：永不被收缩。 */
  protectedIds: readonly string[];
  /** 允许移入 carry 的历史提示身份，**尾部（最旧/最低优先级）优先**。 */
  shrinkOrder: readonly string[];
  /** 计划生成时已溢出到 carry 的历史提示身份。 */
  overflowIds: readonly string[];
  /** 本轮模式不匹配的身份（用于重算 `notDisplayed`）。 */
  modeMismatchIds: readonly string[];
}

export interface PlanMarkSetArgs {
  dirty: readonly UnsavedMark[];
  historical: readonly UnsavedMark[];
  storedCarry: readonly UnsavedMark[];
  adoptedCarry: readonly UnsavedMark[];
  mode: WorkspaceMode;
  alive: AliveProjects;
}

function emptyCounts(): PlanCounts {
  return { dirty: 0, historicalIn: 0, historicalOverflow: 0, carried: 0, notDisplayed: 0, notRetained: 0 };
}

function refusePlan(candidates: readonly UnsavedMark[], reason: PlanRefusal): MarkPlan {
  const unique = dedupe(candidates);
  return {
    marks: [],
    carry: [],
    presentationDegraded: false,
    // 拒绝执行 ⇒ 一条都不会落盘，也没有任何条目"按策略丢弃"
    retention: { retained: 0, droppedByPolicy: 0, lost: unique.length, complete: unique.length === 0 },
    retentionInput: { candidates: unique, droppedByPolicy: [] },
    counts: { ...emptyCounts(), notRetained: unique.length },
    refused: reason,
    tooLarge: false,
    protectedIds: [],
    shrinkOrder: [],
    overflowIds: [],
    modeMismatchIds: [],
  };
}

/**
 * 计划：dirty 全量优先 → 历史预算 → carry 池 → 保留账。
 * **不截断脏标签**：`MAX_MARKS` 是历史提示的预算，不是脏标签的天花板。
 *
 * TASK-2-R1 §R1-01：所有去重都发生在预算切片**之前** ——
 * dirty 身份先占位，historical 与回流 carry 合并后先排除这些身份，重复身份不占预算。
 */
export function planMarkSet(args: PlanMarkSetArgs): MarkPlan {
  // 保留账的输入是**完整**四类来源（含非法模式），不能只取 dirty + historical
  const rawCandidates = dedupe([...args.dirty, ...args.historical, ...args.storedCarry, ...args.adoptedCarry]);

  if (args.mode !== 'legacy' && args.mode !== 'multi') {
    return refusePlan(rawCandidates, 'invalid-mode');
  }

  // ① 脏标签先按身份去重并分流，再全量保留
  const dirtyIn = dedupe(args.dirty);
  const dirtySplit = partitionMarks(dirtyIn, args.mode, args.alive);
  const dirtyIds = new Set(idsOf(dirtyIn));

  // ② carry 先重新判定一次（模式切回来之后要能回流）；dirty 已占用的身份不重复参与
  const carriedIn = dedupe([...args.storedCarry, ...args.adoptedCarry])
    .filter((item) => !dirtyIds.has(identityOf(item)));
  const carriedSplit = partitionMarks(carriedIn, args.mode, args.alive);

  // ③ 唯一去重点：历史池 = 新鲜 hints + 回流 carry，**在预算切片之前**排除 dirty 身份
  const historicalPool = dedupe([...args.historical, ...carriedSplit.eligible])
    .filter((item) => !dirtyIds.has(identityOf(item)));
  const histSplit = partitionMarks(historicalPool, args.mode, args.alive);

  // ④ 身份不足以安全规划 → 明确拒绝，绝不生成可执行的空计划
  const deferred = dedupe([...dirtySplit.deferred, ...histSplit.deferred, ...carriedSplit.deferred]);
  if (deferred.length > 0) return refusePlan(rawCandidates, 'alive-unknown');

  // ⑤ 历史预算：唯一身份数才算预算，重复身份已在上面消除
  const histBudget = Math.min(MAX_HINTS, Math.max(0, MAX_MARKS - dirtySplit.eligible.length));
  const histVisible = histSplit.eligible.slice(0, histBudget);
  const histOverflow = histSplit.eligible.slice(histBudget);

  // ⑥ marks：脏标签在前，历史提示在后；全局去重（构造上已互斥，保留防御）
  const marks = dedupe([...dirtySplit.eligible, ...histVisible]);
  const inMarks = new Set(idsOf(marks));
  const overflowUnique = histOverflow.filter((item) => !inMarks.has(identityOf(item)));

  // ⑦ carry 池：模式不匹配（唯一副本）+ 历史溢出；与 marks 互斥
  const carryPool = dedupe([
    ...dirtySplit.mismatch,
    ...histSplit.mismatch,
    ...carriedSplit.mismatch,
    ...overflowUnique,
  ]).filter((item) => !inMarks.has(identityOf(item)));
  const carry = carryPool.slice(0, MAX_CARRY);
  const notRetained = carryPool.length - carry.length;

  // ⑧ 保留账
  const droppedByPolicy = dedupe([...dirtySplit.drop, ...histSplit.drop, ...carriedSplit.drop]);
  const retention = accountRetention({ input: rawCandidates, marks, carry, droppedByPolicy });

  const protectedIds = idsOf(dirtySplit.eligible);
  const protectedSet = new Set(protectedIds);
  const dirtyInMarks = protectedIds.filter((id) => inMarks.has(id)).length;
  const reflowed = new Set(idsOf(carriedSplit.eligible));
  const shrinkOrder = histVisible
    .filter((item) => {
      const id = identityOf(item);
      // 脏标签与"从 carry 回流"的条目不参与收缩
      return !protectedSet.has(id) && !reflowed.has(id);
    })
    .map(identityOf)
    .reverse();
  const mismatchIds = [...new Set([
    ...idsOf(dirtySplit.mismatch),
    ...idsOf(histSplit.mismatch),
  ])];
  const overflowIds = idsOf(overflowUnique);
  const notDisplayedIds = new Set([...overflowIds, ...mismatchIds]);

  return {
    marks,
    carry,
    presentationDegraded: overflowUnique.length > 0 || notRetained > 0,
    retention,
    retentionInput: { candidates: rawCandidates, droppedByPolicy },
    counts: {
      dirty: dirtyInMarks,
      historicalIn: marks.length - dirtyInMarks,
      historicalOverflow: overflowUnique.length,
      carried: carry.length,
      notDisplayed: notDisplayedIds.size,
      notRetained,
    },
    refused: null,
    tooLarge: false,
    protectedIds,
    shrinkOrder,
    overflowIds,
    modeMismatchIds: mismatchIds,
  };
}

// ---------------------------------------------------------------------------
// TASK-2D：字节收缩（收缩后必须重新结算 retention）
// ---------------------------------------------------------------------------

/**
 * 按 `encodeLen` 收缩到 `MAX_MARKS_LENGTH` 以内。顺序固定：
 * ① 历史提示从尾部（最旧、优先级最低）**移入 carry**（仍是保留）；
 * ② carry 也装不下时，才从 carry 尾部**丢弃**（这一条才是 lost）；
 * ③ 仍超限 → `tooLarge = true`，脏标签一条不动。
 *
 * 返回值里的 `retention` / `counts` / `presentationDegraded` 都是对**收缩后**的集合重算的结果。
 */
export function fitToBudget(
  plan: MarkPlan,
  encodeLen: (marks: readonly UnsavedMark[], carry: readonly UnsavedMark[]) => number,
): MarkPlan {
  if (plan.refused !== null) return plan;

  const marks = [...plan.marks];
  const carry = [...plan.carry];
  const protectedSet = new Set(plan.protectedIds);
  const over = (): boolean => encodeLen(marks, carry) > MAX_MARKS_LENGTH;

  const movedIds: string[] = [];
  for (const id of plan.shrinkOrder) {
    if (!over()) break;
    if (carry.length >= MAX_CARRY) break;
    if (protectedSet.has(id)) continue;
    const index = marks.findIndex((item) => identityOf(item) === id);
    if (index < 0) continue;
    const [entry] = marks.splice(index, 1);
    carry.push(entry);
    movedIds.push(id);
  }

  while (over() && carry.length > 0) {
    carry.pop();
  }

  const tooLarge = over();
  const retention = accountRetention({
    input: plan.retentionInput.candidates,
    marks,
    carry,
    droppedByPolicy: plan.retentionInput.droppedByPolicy,
  });

  const inMarks = new Set(idsOf(marks));
  const inCarry = new Set(idsOf(carry));
  const dirtyCount = plan.protectedIds.filter((id) => inMarks.has(id)).length;
  // `historicalOverflow` 是"因历史预算而未展示的唯一身份"，与它此刻是否仍在 carry 无关：
  // 收缩再从 carry 弹出只会增加 lost，不得让已发生的溢出计数凭空减少（TASK-2-R1 §R1-04）。
  const overflowUniverse = [...new Set([...plan.overflowIds, ...movedIds])];
  const historicalOverflow = overflowUniverse.length;
  const notDisplayedIds = new Set([...overflowUniverse, ...plan.modeMismatchIds]);

  return {
    ...plan,
    marks,
    carry,
    retention,
    // 收缩后的计划必须自描述：下一次再收缩时，已发生的溢出仍要被计入
    overflowIds: overflowUniverse,
    presentationDegraded: historicalOverflow > 0 || retention.lost > 0,
    tooLarge,
    counts: {
      dirty: dirtyCount,
      historicalIn: marks.length - dirtyCount,
      historicalOverflow,
      carried: inCarry.size,
      notDisplayed: notDisplayedIds.size,
      notRetained: retention.lost,
    },
  };
}

/**
 * 字节测量：与写入层 `buildRecord` 的**同一形状**（键名、顺序、digest 长度都一致），
 * 但跳过内容指纹计算 —— `digestOf` 对每条字节做 BigInt 运算，在 1MB 级别上会把
 * 收缩循环拖成秒级。长度一致由 Suite 128 的 `T2-D9` 用真实写入结果钉住。
 *
 * 长度口径（TASK-2-R1 §R1-04）：`true` 是 4 字符、`false` 是 5 字符，
 * 所以默认取 `false`（较长、保守），不会低估体积。
 *
 * 适用范围：**普通 `txn: null` 写入**。迁移事务的 `txn` 长度与 `savedAt` 的特殊长度
 * 由写入层实际序列化校验兜底；迁移相关适配留给 TASK-7，本轮不在此处模拟。
 */
export function measureMarksLength(
  workspaceKey: string,
  marks: readonly UnsavedMark[],
  carry: readonly UnsavedMark[],
  degraded = false,
): number {
  const encoded = JSON.stringify({
    version: MARKS_VERSION,
    workspaceKey,
    savedAt: FIXED_SAVED_AT,
    marks: marks.map(copyMark),
    carry: carry.map(copyMark),
    degraded,
    commit: { txn: null, digest: '0'.repeat(16) },
  });
  return encoded.length;
}

/**
 * 计划 → 写入载荷（TASK-2-R1 §R1-03）。
 *
 * **拒绝的计划绝不返回载荷**：`refused !== null` 时返回 `{ ok: false }`，调用方因此
 * 不可能把"身份未知 / 非法模式"误当成"合法空集合"去删除既有记录。合法性只看
 * `refused`，不依赖 `lost > 0`，也不虚增 lost 或伪造候选来阻挡写入。
 *
 * TASK-3 接入契约：拿到 `ok: false` 必须**保持现状零写入**，不得回退到"空集合删除"；
 * `alive-unknown` 是身份不可判定，与真实容量不足（`tooLarge` / 写入层 `capacity`）语义不同。
 */
export function toMarksPayload(plan: MarkPlan):
  | { ok: true; payload: MarksPayload }
  | { ok: false; reason: PlanRefusal } {
  if (plan.refused !== null) return { ok: false, reason: plan.refused };
  return {
    ok: true,
    payload: {
      marks: plan.marks.map(copyMark),
      carry: plan.carry.map(copyMark),
      degraded: plan.presentationDegraded,
      retention: {
        retained: plan.retention.retained,
        droppedByPolicy: plan.retention.droppedByPolicy,
        lost: plan.retention.lost,
        complete: plan.retention.complete,
      },
      counts: { ...plan.counts },
    },
  };
}

// ---------------------------------------------------------------------------
// TASK-2E：恢复快照纯合并
// ---------------------------------------------------------------------------

export interface MergeResult {
  /** 只用于恢复流程，不回写 V1。 */
  snapshot: PersistedWorkspaceV1;
  /** 放不进 V1 标签槽的标记；**不丢弃**，由恢复流程交给 `adoptMarkHints`。 */
  overflow: UnsavedMark[];
}

/**
 * 纯数据转换：只把 `hadUnsavedChanges` 升级为 true，并在 `MAX_TABS` 内追加新条目。
 * 不修改输入快照、不动 `panes.tabIndex`、不接 carry、不写盘。
 *
 * 生命周期边界（留给 TASK-5 / TASK-6）：旧 V1 的 `hadUnsavedChanges=true` 在独立标记
 * 已被消费/清理之后如何不复活提示，**本轮不处理**，也不改变空记录协议。
 */
export function mergeUnsavedMarks(
  snapshot: PersistedWorkspaceV1,
  marks: readonly UnsavedMark[],
): MergeResult {
  const tabs = snapshot.tabs.map((item) => ({ ...item }));
  const index = new Map<string, number>();
  tabs.forEach((item, i) => {
    // 只有 live 标签才是可升级的"提示槽"；demo 不得被当成 live
    if (item.mode !== 'live') return;
    index.set(identityOf({ projectId: item.projectId, path: item.path }), i);
  });

  const wanted: UnsavedMark[] = [];
  const seen = new Set<string>();
  for (const raw of marks) {
    if ((raw as UnsavedMark & { mode?: string }).mode === 'demo') continue;
    const mark = copyMark(raw);
    if (!isValidMark(mark)) continue;
    const id = identityOf(mark);
    if (seen.has(id)) continue;
    seen.add(id);
    wanted.push(mark);
  }

  const overflow: UnsavedMark[] = [];
  for (const mark of wanted) {
    const id = identityOf(mark);
    const at = index.get(id);
    if (at !== undefined) {
      // 先出现的那一份保持原位，顺序与 panes.tabIndex 都不动
      if (!tabs[at].hadUnsavedChanges) tabs[at] = { ...tabs[at], hadUnsavedChanges: true };
      continue;
    }
    if (tabs.length < MAX_TABS) {
      tabs.push({ projectId: mark.projectId, path: mark.path, mode: 'live', hadUnsavedChanges: true });
      index.set(id, tabs.length - 1);
      continue;
    }
    overflow.push(mark);
  }

  return {
    snapshot: {
      ...snapshot,
      tabs,
      panes: {
        primary: { ...snapshot.panes.primary },
        secondary: { ...snapshot.panes.secondary },
      },
    },
    overflow,
  };
}
