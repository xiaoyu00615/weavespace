/**
 * DR01 · 独立未保存标记通道 —— 写入编排（TASK-3B）
 *
 * 本模块把 TASK-1（存储写入）与 TASK-2（集合规划）组合成**唯一**的写入入口
 * `writeMarksIfAllowed()`。它是一个纯 TS 编排器：
 *
 * - 不依赖 React / DOM / Provider / Autosave；
 * - 存储与端口都通过参数注入（`StorageLike` + `MarkWriterPort`）；
 * - 不重新实现任何存储协议或规划预算：只按顺序调用既有接口；
 * - **拒绝计划零写入**，**记录写入成功才替换内存 hints / carry**；
 * - 端口读取异常一律转成 `port-failed` 报告（**绝不**当成空集合继续写）；
 * - 内存收敛是**一次原子提交**（`replaceMarkState`），失败不改写已落盘的记录。
 *
 * 顺序（与 R7 §6.2 对齐，差异见交付报告）：
 *   ① Live 模式 → ② 工作区身份 → ③ 读旧记录 → ④ 收集来源 → ⑤ 规划 →
 *   ⑥ 容量收缩 → ⑦ 转载荷（拒绝即停） → ⑧ 存储写入 → ⑨ 成功才收敛内存 → ⑩ 结构化报告
 *
 * 本轮明确不做（留给后续任务）：迁移日志推进（`flushMigrationJournal`）、
 * 隔离期 0c 单调写、`unclaimedBatch` 真实认领、迁移提交与来源删除、React NOTICE。
 */
import type { WorkspaceMode } from '../client/client-api.ts';
import { isWorkspaceKey, type StorageLike } from './workspace-persistence.ts';
import {
  readUnsavedMarks,
  writeMarksForAutosave,
  unsavedMarkKey,
  identityOf,
  type MarksWriteReason,
  type RecordWriteResult,
  type UnsavedMark,
} from './unsaved-marks.ts';
import {
  collectMarkSources,
  fitToBudget,
  measureMarksLength,
  planMarkSet,
  toMarksPayload,
  type AliveProjects,
  type MarkHintPort,
  type MarkPlan,
  type MarkSources,
  type PlanCounts,
  type PlanRefusal,
  type PlanTabLike,
} from './unsaved-mark-plan.ts';

/** 编排所需的最小状态投影（`WorkspaceState` 结构兼容）。 */
export interface MarkWriterState {
  /** 客户端模式：demo 一律不写（不得清理 Live 标记）。 */
  mode: 'live' | 'demo';
  /** Host 工作区摘要；非法时**不生成**任何存储键。 */
  workspaceKey: string | null;
  /** Legacy / Multi：决定模式分流。 */
  workspaceMode: WorkspaceMode;
  tabs: readonly PlanTabLike[];
}

/**
 * 一次原子收敛的内存状态（TASK-3B-R1）。
 *
 * 两个数组来自**同一次**已验证落盘的记录，必须一起提交：分两次替换会出现
 * "hints 已换、carry 还是旧的"半状态，下一轮规划就会从两份互相矛盾的内存里派生。
 */
export interface MarkStateSnapshot {
  hints: readonly UnsavedMark[];
  adoptedCarry: readonly UnsavedMark[];
  /** Previously durable identities missing from a newer validated record. */
  retiredHistorical?: readonly UnsavedMark[];
}

/** 端口失败阶段（诊断用；写入报告里可观测）。 */
export type MarkWriterPortStage = 'hints' | 'unclaimed' | 'pending' | 'adopted-carry' | 'persisted-baseline';

/**
 * 运行时端口。`MarkHintPort` 直接用 TASK-2 的定义（`KeyedBatch` 身份契约），
 * 这里只追加"写入即真相"需要的两个方法。
 *
 * `adoptCarry` **不在本轮范围**：运行时还没有 carry 认领入口，
 * 只提供已认领 carry 的只读快照与原子替换通道。
 */
export interface MarkWriterPort extends MarkHintPort {
  /** 已认领、尚未落盘的 carry（只读快照）。 */
  adoptedCarry(): readonly UnsavedMark[];
  /** Same-key identities this page has actually observed in a valid record. */
  knownPersistedMarks?(): readonly UnsavedMark[];
  /**
   * 用**落盘结果**原子替换内存提示与暂存 carry（写入失败时不得调用）。
   * 实现方必须先完成全部准备，再做一次性提交；抛异常表示"两份都没换"。
   */
  replaceMarkState(next: MarkStateSnapshot): void;
}

export interface MarkWriterOptions {
  storage: StorageLike | null;
  /**
   * 项目成员可信度**必须显式传入**：不允许由编排层从 `projects.length` 推断
   * （空列表既可能是"没有项目"，也可能是"还没加载"，两者不能混为一谈）。
   */
  alive: AliveProjects;
  /** 指针里的项目 id 只作诊断（R7 §4.4 PointerMeta），缺省为空。 */
  pointerProjects?: readonly string[];
  /** Production retention: do not erase unadopted disk marks on first write/reconnect. */
  retainStoredMarks?: boolean;
}

/**
 * 报告状态。**不同失败原因不得合并成成功**：
 * - `capacity` / `too-large` 是容量与体积问题，原因保留在 `reason`（含 `too-many`）；
 * - `transaction-conflict` / `guarded` 是迁移与日志保护，零写入；
 * - `port-failed` 是端口读取抛异常：零写入、零内存更新，`stage` 指出是哪一路；
 * - `written-pointer-failed` 是"记录已成功、指针待修复"，与 `written` 分开；
 * - `written-sync-failed` 是"记录已落盘、内存收敛失败"，**不回滚磁盘**。
 */
export type MarkWriterStatus =
  | 'skipped-demo'
  | 'skipped-invalid-key'
  | 'unavailable'
  | 'unreadable'
  | 'alive-unknown'
  | 'invalid-mode'
  | 'capacity'
  | 'too-large'
  | 'transaction-conflict'
  | 'guarded'
  | 'quota'
  | 'verify-failed'
  | 'delete-unconfirmed'
  | 'port-failed'
  | 'written-sync-failed'
  | 'written'
  | 'written-pointer-failed';

export type MarkWriterPointer =
  | 'confirmed' | 'repaired' | 'failed' | 'cleared' | 'untouched' | 'none';

export interface MarkWriterReport {
  status: MarkWriterStatus;
  /** 写入层原始原因或计划拒绝原因；未进入该阶段时为 null。 */
  reason: MarksWriteReason | PlanRefusal | null;
  /** 计划层计数（拒绝计划也有值；前置守卫阶段为全零）。 */
  counts: PlanCounts;
  /** 只有真正调用过写入层才有值。 */
  record: RecordWriteResult | null;
  pointer: MarkWriterPointer;
  pointerWrites: number;
  /** 是否已用落盘结果原子替换内存 hints / adoptedCarry。 */
  replaced: boolean;
  /** 旧记录不可解析但可重建：本轮以空 carry 重新规划，不把无法验证的内容当旧条目。 */
  corrupt: boolean;
  /** 计划（诊断用，含进程内字段；**绝不序列化**）。 */
  plan: MarkPlan | null;
  /** `port-failed` 时可观测的失败阶段；其余状态为 null。 */
  stage: MarkWriterPortStage | null;
}

function emptyCounts(): PlanCounts {
  return { dirty: 0, historicalIn: 0, historicalOverflow: 0, carried: 0, notDisplayed: 0, notRetained: 0 };
}

function skipped(status: MarkWriterStatus): MarkWriterReport {
  return {
    status,
    reason: null,
    counts: emptyCounts(),
    record: null,
    pointer: 'none',
    pointerWrites: 0,
    replaced: false,
    corrupt: false,
    plan: null,
    stage: null,
  };
}

/** 写入层失败原因 → 报告状态。`reason` 仍保留原始值，避免不同原因被合并。 */
function statusOfReason(reason: MarksWriteReason): MarkWriterStatus {
  switch (reason) {
    case 'too-many': return 'capacity';
    case 'capacity': return 'capacity';
    case 'too-large': return 'too-large';
    case 'guarded':
    case 'guarded-monotone': return 'guarded';
    case 'transaction-conflict': return 'transaction-conflict';
    case 'quota': return 'quota';
    case 'verify-failed': return 'verify-failed';
    case 'delete-unconfirmed': return 'delete-unconfirmed';
    case 'unavailable': return 'unavailable';
    case 'unreadable': return 'unreadable';
  }
}

function refused(report: Omit<MarkWriterReport, 'replaced' | 'stage'>): MarkWriterReport {
  return { ...report, replaced: false, stage: null };
}

/** 端口读取异常的内部信号：只用于把"哪一路失败"带回编排层。 */
class PortFailure extends Error {
  readonly stage: MarkWriterPortStage;
  constructor(stage: MarkWriterPortStage) {
    super(`mark port failed: ${stage}`);
    this.stage = stage;
  }
}

/**
 * 端口读取守卫：异常一律转成带阶段的内部信号，**绝不**降级成空集合。
 * 调用方在外层统一捕获并返回 `port-failed`（零写入、零内存更新）。
 */
function guardPort<T>(stage: MarkWriterPortStage, read: () => T): T {
  try {
    return read();
  } catch {
    throw new PortFailure(stage);
  }
}

/** 只包装来源方法：`collectMarkSources` 内部会各自调用一次。 */
function guardedPort(port: MarkWriterPort): MarkHintPort {
  return {
    unsavedHints: () => guardPort('hints', () => port.unsavedHints()),
    unclaimedBatch: () => guardPort('unclaimed', () => port.unclaimedBatch()),
    pendingBatch: () => guardPort('pending', () => port.pendingBatch()),
  };
}

function portFailed(stage: MarkWriterPortStage | null, corrupt: boolean): MarkWriterReport {
  return {
    status: 'port-failed',
    reason: null,
    counts: emptyCounts(),
    record: null,
    pointer: 'none',
    pointerWrites: 0,
    replaced: false,
    corrupt,
    plan: null,
    stage,
  };
}

/**
 * 唯一写入入口。
 *
 * 失败一律以报告返回，不抛异常：调用方（未来的 autosave 钩子）必须能在
 * 任何失败下保持 V1 快照写入路径不受影响。
 */
export function writeMarksIfAllowed(
  state: MarkWriterState,
  port: MarkWriterPort,
  options: MarkWriterOptions,
): MarkWriterReport {
  // ① Demo：不清 Live 标记，也不生成空集合
  if (state.mode !== 'live') return skipped('skipped-demo');

  // ② 身份：非法 key 不生成存储键；不得用临时 key 顶替
  const workspaceKey = state.workspaceKey;
  if (!isWorkspaceKey(workspaceKey)) return skipped('skipped-invalid-key');

  // ③ 旧记录：读不出来 / 不可写 → 零写入；可重建的损坏记录**不得**当作旧条目
  const stored = readUnsavedMarks(options.storage, workspaceKey);
  if (stored.kind === 'unavailable') {
    return refused({
      status: 'unavailable', reason: null, counts: emptyCounts(), record: null,
      pointer: 'none', pointerWrites: 0, corrupt: false, plan: null,
    });
  }
  if (stored.kind === 'invalid' && !stored.writable) {
    return refused({
      status: 'unreadable', reason: null, counts: emptyCounts(), record: null,
      pointer: 'none', pointerWrites: 0, corrupt: stored.corrupt, plan: null,
    });
  }
  if (options.retainStoredMarks && (stored.kind === 'invalid'
      || (stored.kind === 'present' && stored.commit?.txn !== null))) {
    const status = stored.kind === 'invalid' ? 'unreadable' : 'guarded';
    return refused({
      status, reason: status, counts: emptyCounts(), record: null,
      pointer: 'none', pointerWrites: 0, corrupt: stored.corrupt, plan: null,
    });
  }
  const storedCarry = stored.kind === 'present' ? stored.carry : [];

  // ④ 来源：身份契约全部由 TASK-2 的 KeyedBatch 判定，这里不补造 key。
  //    端口抛异常 = 来源未知，**不是"没有标记"**：零写入 + 零内存更新，并带阶段上报。
  let sources: MarkSources;
  let adoptedCarry: readonly UnsavedMark[];
  let known: readonly UnsavedMark[] = [];
  try {
    sources = collectMarkSources(state, guardedPort(port));
    adoptedCarry = guardPort('adopted-carry', () => port.adoptedCarry());
    if (options.retainStoredMarks && port.knownPersistedMarks) {
      known = guardPort('persisted-baseline', () => port.knownPersistedMarks!());
    }
  } catch (err) {
    const stage = err instanceof PortFailure ? err.stage : null;
    return portFailed(stage, stored.corrupt);
  }

  // A prior validated same-key identity that disappeared from a *present*
  // newer record must not be replayed from historical memory. A fresh dirty
  // tab is independent evidence and always wins. Missing whole record is
  // ambiguous (e.g. storage eviction), so retain history in that case.
  const onDisk = new Set([...stored.marks, ...stored.carry].map(identityOf));
  const dirtyIds = new Set(sources.dirty.map(identityOf));
  const retired = options.retainStoredMarks && stored.kind === 'present'
    ? known.filter(mark => !onDisk.has(identityOf(mark)) && !dirtyIds.has(identityOf(mark))) : [];
  const retiredIds = new Set(retired.map(identityOf));
  const keep = (mark: UnsavedMark) => !retiredIds.has(identityOf(mark));
  // ⑤ 规划：alive 是显式依赖（不接受"从 projects.length 推断"）
  const plan = planMarkSet({
    dirty: sources.dirty,
    historical: options.retainStoredMarks && stored.kind === 'present'
      ? [...sources.historical.filter(keep), ...stored.marks] : sources.historical,
    storedCarry,
    adoptedCarry: adoptedCarry.filter(keep),
    mode: state.workspaceMode,
    alive: options.alive,
  });

  // ⑥ 收缩：长度口径与写入层同形状（measureMarksLength），保留账用收缩后结果
  const fitted = fitToBudget(plan, (marks, carry) => measureMarksLength(workspaceKey, marks, carry));

  // ⑦ 载荷：拒绝计划绝不转成"可写空集合"
  const converted = toMarksPayload(fitted);
  if (!converted.ok) {
    return refused({
      status: converted.reason === 'alive-unknown' ? 'alive-unknown' : 'invalid-mode',
      reason: converted.reason,
      counts: fitted.counts,
      record: null,
      pointer: 'none',
      pointerWrites: 0,
      corrupt: stored.corrupt,
      plan: fitted,
    });
  }

  // ⑧ 存储写入：普通自动保存 txn=null；记录 / 指针 / 读回语义完全交给 TASK-1
  // A last-moment same-key raw check catches observable interleaving; localStorage
  // is not a cross-window CAS. Keep old data rather than overwrite a changed read.
  const originalStorage = options.storage;
  const recordKey = unsavedMarkKey(workspaceKey);
  const verifyOriginal = () => {
    if (recordKey === null || originalStorage?.getItem(recordKey) !== stored.raw) {
      throw new Error('mark record changed before write');
    }
  };
  const guardedStorage = options.retainStoredMarks && originalStorage ? {
    getItem: (key: string) => originalStorage.getItem(key),
    setItem: (key: string, value: string) => {
      if (key === recordKey) verifyOriginal();
      originalStorage.setItem(key, value);
    },
    removeItem: (key: string) => {
      if (key === recordKey) verifyOriginal();
      originalStorage.removeItem(key);
    },
  } : originalStorage;
  const result = writeMarksForAutosave(
    guardedStorage,
    workspaceKey,
    converted.payload,
    { mode: state.workspaceMode, projects: [...(options.pointerProjects ?? [])] },
    { txn: null },
  );

  // 记录失败 → 内存保持原样（指针失败不算记录失败，见 ⑨）
  if (!result.record.ok) {
    return refused({
      status: statusOfReason(result.record.reason),
      reason: result.record.reason,
      counts: fitted.counts,
      record: result.record,
      pointer: result.pointer,
      pointerWrites: result.pointerWrites,
      corrupt: stored.corrupt,
      plan: fitted,
    });
  }

  // ⑨ 写入即真相：只有记录**已验证成功**才收敛内存，且两份状态**一次原子提交**
  try {
    port.replaceMarkState({ hints: fitted.marks, adoptedCarry: fitted.carry,
      ...(retired.length > 0 ? { retiredHistorical: retired } : {}),
    });
  } catch {
    /*
     * 收敛失败**不回滚已落盘的记录**：磁盘记录已经过读回验证，是权威事实；
     * 回删只会让"已经写成功的东西"消失。这里如实报告半状态，让调用方（TASK-3C）
     * 决定下一轮如何重新对齐——下一轮写入会用磁盘记录重建同一份内存状态。
     */
    return {
      status: 'written-sync-failed',
      reason: null,
      counts: fitted.counts,
      record: result.record,
      pointer: result.pointer,
      pointerWrites: result.pointerWrites,
      replaced: false,
      corrupt: stored.corrupt,
      plan: fitted,
      stage: null,
    };
  }

  // ⑩ 指针失败单独报告：记录已经是权威，不得伪装成记录失败
  return {
    status: result.pointer === 'failed' ? 'written-pointer-failed' : 'written',
    reason: null,
    counts: fitted.counts,
    record: result.record,
    pointer: result.pointer,
    pointerWrites: result.pointerWrites,
    replaced: true,
    corrupt: stored.corrupt,
    plan: fitted,
    stage: null,
  };
}
