/**
 * DR01 · Verified Projects 可信成员集合状态机（TASK-3E-3 / R1 收口）
 *
 * 唯一职责：回答一个问题——**此刻能不能把一份 Host 快照当作"可信成员集合"**。
 * 纯状态机 + 窄端口，不含 HTTP、不含 React、不碰存储、不删标记。
 *
 * 三条不可让渡的原则：
 * 1. **可信度不足 ≠ 项目已不存在**。拿不到证据就是 `unknown`，绝不是"空集合"；
 * 2. **证据失效不可逆**：一旦作废，只有一次新的有效核验能恢复 `verified`，
 *   旧快照不能因为"key 又变回来了"自动复活；
 * 3. **旧请求不得修改不属于它的工作区状态**：迟到结果按票据**对象身份**丢弃，
 *   被后来者取代的请求连状态都不许碰。
 *
 * R1 修订（对应复审 DR01–DR05）：
 * - 票据身份 = **对象身份**（`currentTicket !== ticket`），数字编号只用于诊断；
 *   票据的归属证据由实例私有持有（`WeakMap`），对外只给冻结副本；
 * - 已登记证据绑定完整归属（mode / workspaceMode / key / loadEpoch / identityRevision /
 *   ids），并由状态机自己的正式出口 `verifiedForWrite()` 复核——发现不一致就**当场作废**，
 *   不会只返回 null 而把旧证据留着；
 * - 集合比较严格化：双侧都不许有重复成员，非法 projectId 直接判不等（不做过滤修补）；
 * - 新快照摘要必须是 `^[0-9a-f]{64}$`；V1 历史记录的宽松判据保持冻结、互不影响；
 * - 发起时就处于身份待同步的核验，即使 pending 在途中解除也不得成为证据。
 *
 * 与既有模块的边界：
 * - 输入来自 Client 协议层（`workspaceSnapshot()`）——本模块**不**重新解析 HTTP，
 *   只补业务语义（归属、成员一致、空工作区矛盾）与关键输入守卫；
 * - 输出**只有一个**正式出口 `verifiedForWrite()`，喂给 `aliveForWrite()`
 *   （`unsaved-mark-runtime.ts` 完全冻结）。没有第二条"纯转换"通道可以被拿来绕过
 *   状态机生命周期。
 *
 * 设计依据：`docs/evidence/…/task3e-identity-projects-contract-design.md` §7–§11
 * （独立提交 `34998b9`）；差异记录在交付报告 §15 与 R1 章节。
 */
import type {
  WorkspaceMode,
  WorkspaceSnapshot,
  WorkspaceSnapshotOutcome,
} from '../client/client-api.ts';
import { WorkspaceSnapshotError } from '../client/client-api.ts';
import type { VerifiedProjects } from './unsaved-mark-runtime.ts';

/* ------------------------------------------------------------------ *
 * 1. 状态与理由
 * ------------------------------------------------------------------ */

/**
 * 不可证的具体理由。
 *
 * 每一个都必须能被真实事件产生（Suite 135 逐个覆盖）——`reason` 是**结构化**的，
 * 调用方禁止用文案匹配来代替它。
 */
export type VerifiedUnknownReason =
  /** 核验已发起，结果未落地。 */
  | 'loading'
  /** Demo 模式：没有 Host，也就没有成员集合。 */
  | 'demo'
  /** 工作区是 Legacy：没有项目集合可言。 */
  | 'legacy'
  /** 这次请求没拿到可用端点响应（404）。**不代表** Host 一定是 Legacy。 */
  | 'host-unsupported'
  /** 非 200 的 HTTP 错误、网络失败、超时。 */
  | 'request-failed'
  /** 200 但形状 / 字段不合法（含非 JSON）。 */
  | 'invalid-shape'
  /** 快照说这一次没有身份（`workspaceKey === null`，含空工作区）。 */
  | 'identity-null'
  /** 客户端身份正处于待同步窗口（含"发起时就已经 pending"）。 */
  | 'identity-pending'
  /** Host 有结构变更事务在途：这份快照属于"正在变"的状态。 */
  | 'mutating'
  /** 请求在途时工作区归属变了（代次 / 身份修订号推进）。 */
  | 'stale'
  /** 当前工作区摘要与发起核验时不同。 */
  | 'workspace-changed'
  /** 快照成员集合与客户端项目列表不一致（缺项 / 多项 / 重复 / 非法 id）。 */
  | 'membership-mismatch'
  /** 快照自身跨字段矛盾：有效摘要却声称没有任何成员。 */
  | 'inconsistent-snapshot';

/** 全部理由（完整性测试遍历用；新增一种理由必须同步这里）。 */
export const ALL_VERIFIED_UNKNOWN_REASONS: readonly VerifiedUnknownReason[] = [
  'loading',
  'demo',
  'legacy',
  'host-unsupported',
  'request-failed',
  'invalid-shape',
  'identity-null',
  'identity-pending',
  'mutating',
  'stale',
  'workspace-changed',
  'membership-mismatch',
  'inconsistent-snapshot',
];

export interface VerifiedAbsent {
  kind: 'absent';
}

export interface VerifiedUnknown {
  kind: 'unknown';
  reason: VerifiedUnknownReason;
}

/**
 * 已取得可信证据。
 *
 * 三个字段**必须来自同一次快照**：`workspaceKey` 与 `ids` 拆自两个请求就会出现
 * "身份属于 N、成员属于 N+1"的错配，这正是 3E 要消灭的东西。
 *
 * 这是**诊断视图**，不是写入凭据：能不能写由 `verifiedForWrite()` 决定
 * （它会按实时归属复核，并在失效时当场作废）。
 */
export interface VerifiedPresent {
  kind: 'verified';
  workspaceKey: string;
  ids: readonly string[];
  /** Host 的结构变更代数（诊断 / 失效判据用，不是客户端时钟）。 */
  revision: number;
}

export type VerifiedState = VerifiedAbsent | VerifiedUnknown | VerifiedPresent;

/* ------------------------------------------------------------------ *
 * 2. 归属与票据
 * ------------------------------------------------------------------ */

/**
 * 发起核验时捕获的客户端归属。
 *
 * 三个计数器刻意分开（见报告 §6）：
 * - `loadEpoch`：加载代次，切模式 / 重连 / 换工作区时推进（`createLoadEpoch()`）；
 * - `identityRevision`：身份修订号，**每次摘要落定**都 +1（`createWorkspaceKeyRevision()`）；
 * - 票据身份：本模块内部的**对象身份**。
 *
 * 只比较 `workspaceKey` 字符串是不够的：`K1 → Demo → K1` 与 `K1 → K2 → K1` 都能
 * 回到同一个字符串，但中间已经换过工作区。
 */
export interface ClientWorkspaceOwnership {
  mode: 'live' | 'demo';
  workspaceMode: WorkspaceMode;
  workspaceKey: string | null;
  loadEpoch: number;
  identityRevision: number;
  identityPending: boolean;
  /** 客户端当前的项目列表（顺序无关；只取 id）。 */
  projectIds: readonly string[];
}

/**
 * 一次核验的票据（对外只读）。
 *
 * `ownership` 是给**诊断 / 日志**看的冻结快照；结算**绝不读它**——真正的权威副本
 * 保存在状态机私有的 `WeakMap` 里（见 `TicketEvidence`）。因此：
 * - 跨实例传递的票据在本实例查不到私有记录 → 直接忽略；
 * - 复制票据字段得到的新对象查不到私有记录 → 直接忽略；
 * - 篡改 `id` 不会让任何票据获得结算资格（身份是对象，不是数字）。
 */
export interface VerificationTicket {
  readonly id: number;
  readonly ownership: Readonly<ClientWorkspaceOwnership>;
}

/** 状态机私有持有的票据证据：这一份才是结算时使用的历史归属。 */
interface TicketEvidence {
  readonly ownership: ClientWorkspaceOwnership;
}

/** 状态机只需要能读出"此刻的归属"。 */
export interface VerifiedProjectsHost {
  ownership(): ClientWorkspaceOwnership;
}

/** 结算结果：`applied` 表示状态已更新；`ignored` 表示这张票据无权改动状态。 */
export type SettleOutcome =
  | { status: 'applied'; state: VerifiedState }
  | { status: 'ignored'; why: 'stale-ticket' | 'already-settled' };

export interface VerifiedProjectsMachine {
  state(): VerifiedState;
  /**
   * 发起一次核验：推进核验代次、捕获归属、**立即作废旧证据**、状态转
   * `unknown/loading`。旧票据从这一刻起无权再改状态。
   */
  beginVerification(): VerificationTicket;
  /** 成功拿到协议层结论（含 `UNSUPPORTED`）。 */
  settleVerification(ticket: VerificationTicket, outcome: WorkspaceSnapshotOutcome): SettleOutcome;
  /** 协议层抛错（`WorkspaceSnapshotError` 或网络异常）。 */
  rejectVerification(ticket: VerificationTicket, error: unknown): SettleOutcome;
  /**
   * 显式失效：工作区切换 / 模式切换 / 重连 / 成员变更开始 / 身份待同步……
   * 清除旧 `verified` **并**让所有在途票据失效。
   */
  invalidate(reason: VerifiedUnknownReason): SettleOutcome;
  /**
   * 正式的可信集合读取出口（**唯一**）。
   *
   * 它不只做数据转换：会把已登记证据与**宿主实时归属**逐项复核，
   * 发现不一致就当场作废（转 `unknown`）并返回 `null`。
   * 因此"返回过 null 之后旧证据又复活"是不可能的——证据已经被清掉。
   */
  verifiedForWrite(): VerifiedProjects | null;
}

/* ------------------------------------------------------------------ *
 * 3. 输入守卫
 * ------------------------------------------------------------------ */

/** 与 `packages/project-registry/config.ts` 的 `PROJECT_ID_RE` 一字不差。 */
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * 新快照摘要的形状：64 个小写十六进制字符。
 *
 * 比 `isWorkspaceKey`（V1 历史记录的宽松判据，16–128 位）严格得多——历史记录要向后
 * 兼容，新证据不需要。两者**互不影响**：V1 的 `isWorkspaceKey` 保持冻结，这里只用于
 * "能不能登记为新证据"。
 */
const SNAPSHOT_KEY_RE = /^[0-9a-f]{64}$/;

function isSnapshotKey(value: unknown): value is string {
  return typeof value === 'string' && SNAPSHOT_KEY_RE.test(value);
}

function isSafeRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** 深拷贝 + 冻结：嵌套数组也冻结，不能只冻最外层。 */
function freezeOwnership(source: ClientWorkspaceOwnership): Readonly<ClientWorkspaceOwnership> {
  return Object.freeze({
    mode: source.mode,
    workspaceMode: source.workspaceMode,
    workspaceKey: source.workspaceKey,
    loadEpoch: source.loadEpoch,
    identityRevision: source.identityRevision,
    identityPending: source.identityPending,
    projectIds: Object.freeze([...source.projectIds]) as readonly string[],
  });
}

/** 内部权威副本（可变对象，但只存在于状态机闭包里）。 */
function copyOwnership(source: ClientWorkspaceOwnership): ClientWorkspaceOwnership {
  return {
    mode: source.mode,
    workspaceMode: source.workspaceMode,
    workspaceKey: source.workspaceKey,
    loadEpoch: source.loadEpoch,
    identityRevision: source.identityRevision,
    identityPending: source.identityPending,
    projectIds: [...source.projectIds],
  };
}

/**
 * 严格集合相等（DR04）：
 * - 双侧都不许有重复成员（长度 ≠ Set.size 即视为非法，**不做去重修补**）；
 * - 每个 projectId 必须符合既有身份规则（非法 id 直接判不等）；
 * - 长度一致 + 双侧互相包含（顺序无关）。
 */
function strictSetEquals(left: readonly string[], right: readonly string[]): boolean {
  if (!left.every((id) => PROJECT_ID_RE.test(id))) return false;
  if (!right.every((id) => PROJECT_ID_RE.test(id))) return false;
  const a = new Set(left);
  const b = new Set(right);
  if (a.size !== left.length) return false; // 左侧有重复
  if (b.size !== right.length) return false; // 右侧有重复
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * 从快照里取成员 id；形状不合法返回 `null`（**不**做过滤与修补）。
 *
 * 特别注意：`UNAVAILABLE` 项目**照收**——它只是暂时读不到根，仍然是一个成员；
 * 过滤掉它会把该项目的历史标记判成"已移除"。
 */
function idsOfSnapshot(projects: unknown): string[] | null {
  if (!Array.isArray(projects)) return null;
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of projects as unknown[]) {
    if (typeof item !== 'object' || item === null) return null;
    const row = item as { projectId?: unknown; status?: unknown };
    if (typeof row.projectId !== 'string' || !PROJECT_ID_RE.test(row.projectId)) return null;
    if (row.status !== 'READY' && row.status !== 'UNAVAILABLE') return null;
    if (seen.has(row.projectId)) return null;
    seen.add(row.projectId);
    ids.push(row.projectId);
  }
  return ids;
}

/* ------------------------------------------------------------------ *
 * 4. 判定
 * ------------------------------------------------------------------ */

/**
 * 归属漂移：票据发起时的客户端归属与"现在"不一致。
 *
 * 这是**迟到结果**的判据。返回 `null` 表示没有漂移，可以继续看快照内容。
 */
function ownershipDrift(
  was: ClientWorkspaceOwnership,
  now: ClientWorkspaceOwnership,
): VerifiedUnknownReason | null {
  // 模式切换：Demo 没有成员集合；Live→Demo 之后旧结果一律无意义
  if (now.mode !== was.mode) return now.mode === 'demo' ? 'demo' : 'stale';
  // 工作区模式切换（multi ↔ legacy）：成员集合的含义整个变了
  if (now.workspaceMode !== was.workspaceMode) {
    return now.workspaceMode === 'legacy' ? 'legacy' : 'workspace-changed';
  }
  // 代次 / 身份修订号推进：中间换过工作区或重连过（含 ABA：K1→Demo→K1、K1→K2→K1）
  if (now.loadEpoch !== was.loadEpoch) return 'stale';
  if (now.identityRevision !== was.identityRevision) return 'stale';
  // 摘要变了：这次证据属于别的工作区
  if (now.workspaceKey !== was.workspaceKey) return 'workspace-changed';
  // 客户端自己的项目列表在请求在途时变了：这份成员集合已经不是"当前"的
  if (!strictSetEquals(now.projectIds, was.projectIds)) return 'membership-mismatch';
  return null;
}

/**
 * 已登记证据 vs 实时归属（`verifiedForWrite()` 的判据）。
 *
 * 与票据漂移的区别：这里比的是"证据成立时"的归属，而且是**正式出口**——所以
 * 判定结果要被真的执行（作废证据），不能只回一个 `null`。
 */
function evidenceDrift(
  evidence: ClientWorkspaceOwnership,
  now: ClientWorkspaceOwnership,
): VerifiedUnknownReason | null {
  if (now.mode !== 'live') return 'demo';
  if (now.workspaceMode !== 'multi') return 'legacy';
  if (now.identityPending) return 'identity-pending';
  if (now.loadEpoch !== evidence.loadEpoch) return 'stale';
  if (now.identityRevision !== evidence.identityRevision) return 'stale';
  if (now.workspaceKey !== evidence.workspaceKey) return 'workspace-changed';
  if (!strictSetEquals(now.projectIds, evidence.projectIds)) return 'membership-mismatch';
  return null;
}

/**
 * 快照是否具备"可信成员集合"资格（§6.1 的 14 条）。
 *
 * 任一条件不满足都返回 `unknown` 的具体理由——**绝不**退化成空集合。
 */
function evaluateSnapshot(
  was: ClientWorkspaceOwnership,
  snapshot: WorkspaceSnapshot,
  now: ClientWorkspaceOwnership,
): VerifiedState {
  const drift = ownershipDrift(was, now);
  if (drift !== null) return { kind: 'unknown', reason: drift };

  /*
   * 发起时就已经处于"身份待同步"：这次核验从出生起就没有资格。
   * 即使 pending 在途中解除、key 与修订号都没变，也不能直接把它当成证据——
   * 必须等身份同步结束后的**新一轮**核验（DR05 §7.2）。
   */
  if (was.identityPending) return { kind: 'unknown', reason: 'identity-pending' };

  if (now.mode !== 'live') return { kind: 'unknown', reason: 'demo' };
  if (now.workspaceMode !== 'multi') return { kind: 'unknown', reason: 'legacy' };
  if (now.identityPending) return { kind: 'unknown', reason: 'identity-pending' };

  // 协议层已经校验过一遍；这里仍重查关键结构，因为状态机的证据一旦登记就会被
  // 当作"成员集合真相"使用，不能只信上游的类型标注。
  if (snapshot.status !== 'APPLIED') return { kind: 'unknown', reason: 'invalid-shape' };
  if (snapshot.workspaceMode !== 'multi') return { kind: 'unknown', reason: 'invalid-shape' };
  if (snapshot.mutating !== false) return { kind: 'unknown', reason: 'mutating' };
  if (snapshot.workspaceKey === null) return { kind: 'unknown', reason: 'identity-null' };
  // 新证据一律要求 64 位小写十六进制（V1 历史记录的宽松判据不适用于这里）
  if (!isSnapshotKey(snapshot.workspaceKey)) return { kind: 'unknown', reason: 'invalid-shape' };
  if (!isSafeRevision(snapshot.revision)) return { kind: 'unknown', reason: 'invalid-shape' };
  // 快照与当前工作区必须是同一个身份：否则这份成员集合属于别的窗口/工作区
  if (snapshot.workspaceKey !== now.workspaceKey) {
    return { kind: 'unknown', reason: 'workspace-changed' };
  }

  const ids = idsOfSnapshot(snapshot.projects);
  if (ids === null) return { kind: 'unknown', reason: 'invalid-shape' };
  /*
   * 空工作区的安全契约：Host 的 `entries.size === 0` 必然给出 `workspaceKey === null`
   * （`project-runtime.ts:978-980`）。所以"有效摘要 + 空列表"是不可能同时成立的组合。
   * 协议层（Suite 134 T02）允许它通过是为了**保留原始字段**，不代表可以登记：
   * 一旦把它当可信空集合，计划层会把所有项目标记扔进 drop 桶（"项目已移除"）。
   */
  if (ids.length === 0) return { kind: 'unknown', reason: 'inconsistent-snapshot' };
  if (!strictSetEquals(ids, now.projectIds)) {
    return { kind: 'unknown', reason: 'membership-mismatch' };
  }

  return {
    kind: 'verified',
    workspaceKey: snapshot.workspaceKey,
    ids,
    revision: snapshot.revision,
  };
}

/** 协议层异常 → 不可证理由（§9 的映射表）。 */
function reasonOfError(error: unknown): VerifiedUnknownReason {
  if (error instanceof WorkspaceSnapshotError) {
    if (error.reason === 'http-status') {
      // 404 只说明"这一次没拿到可用端点响应"：可能是 Legacy / 静态 / 旧版 / 代理，
      // 但**不能**据此断定 Host 的运行模式，更不得自动切换模式。
      return error.httpStatus === 404 ? 'host-unsupported' : 'request-failed';
    }
    if (error.reason === 'not-json') return 'invalid-shape';
    // 200 但字段 / 结构不合法：属于"Host 给了坏数据"，不是网络问题
    return 'invalid-shape';
  }
  // 网络中断、超时、以及任何不认识的东西：保守地当作"这次没拿到"
  return 'request-failed';
}

/* ------------------------------------------------------------------ *
 * 5. 状态机
 * ------------------------------------------------------------------ */

/**
 * 已登记证据（私有）：除了对外可见的三个字段，还绑定**完整的归属**。
 *
 * 这些字段缺一不可：只绑 key 与 ids 时，`K1 → K2 → K1` 这种 ABA 就能让旧证据
 * 重新"看起来有效"。
 */
interface RegisteredEvidence {
  workspaceKey: string;
  ids: readonly string[];
  revision: number;
  ownership: ClientWorkspaceOwnership;
}

export function createVerifiedProjectsMachine(host: VerifiedProjectsHost): VerifiedProjectsMachine {
  let state: VerifiedState = { kind: 'absent' };
  /** 当前有权结算的票据（**对象身份**，不是编号）；`null` 表示没有在途请求。 */
  let currentTicket: VerificationTicket | null = null;
  let sequence = 0;
  /** 票据私有的归属证据：结算只用这里，绝不读票据上那份对外副本。 */
  const evidenceOf = new WeakMap<VerificationTicket, TicketEvidence>();
  /** 已结算的票据：**一次性**，重复结算不得覆盖已产生的状态。 */
  const settled = new WeakSet<VerificationTicket>();
  /** 已登记证据（`state.kind === 'verified'` 时必然非 null）。 */
  let registered: RegisteredEvidence | null = null;

  const snapshotState = (): VerifiedState => {
    if (state.kind === 'verified') {
      // 每次导出都重新构造：调用方改这个数组不会污染内部证据
      return Object.freeze({
        kind: 'verified' as const,
        workspaceKey: state.workspaceKey,
        ids: Object.freeze([...state.ids]) as readonly string[],
        revision: state.revision,
      });
    }
    return { ...state };
  };

  /** 清掉证据 + 摘牌：两者必须同时发生，否则会出现"证据还在、票据也还能写"的窗口。 */
  const dropEvidence = (reason: VerifiedUnknownReason): VerifiedState => {
    currentTicket = null;
    registered = null;
    state = { kind: 'unknown', reason };
    return snapshotState();
  };

  /**
   * 票据结算的统一入口。
   *
   * 顺序不可交换：
   * 1. 本实例没有这张票据的私有记录（跨实例票据 / 复制票据）→ 直接忽略；
   * 2. 已结算过 → 忽略（一次票据只有一次话语权）；
   * 3. 不是当前票据 → **一个字段都不改**（被后来者取代的旧请求无权改状态）；
   * 4. 是当前票据 → 先摘牌再求值，避免求值过程中的重入把同一张票据结两次。
   */
  const settle = (
    ticket: VerificationTicket,
    decide: (was: ClientWorkspaceOwnership, now: ClientWorkspaceOwnership) => VerifiedState,
  ): SettleOutcome => {
    const record = evidenceOf.get(ticket);
    if (!record) return { status: 'ignored', why: 'stale-ticket' };
    if (settled.has(ticket)) return { status: 'ignored', why: 'already-settled' };
    settled.add(ticket);
    if (currentTicket !== ticket) return { status: 'ignored', why: 'stale-ticket' };
    currentTicket = null;

    const now = copyOwnership(host.ownership());
    const next = decide(record.ownership, now);
    registered = next.kind === 'verified' ? {
      workspaceKey: next.workspaceKey,
      ids: next.ids,
      revision: next.revision,
      ownership: copyOwnership(now),
    } : null;
    state = next;
    return { status: 'applied', state: snapshotState() };
  };

  return {
    state: snapshotState,

    beginVerification() {
      sequence += 1;
      const now = copyOwnership(host.ownership());
      const ticket: VerificationTicket = Object.freeze({
        id: sequence,
        // 对外只给冻结副本：连嵌套数组也冻结（Object.freeze 只冻一层是不够的）
        ownership: freezeOwnership(now),
      });
      // 私有证据是**另一份**拷贝：即使调用方用某些手段改掉了对外那份，也不影响结算
      evidenceOf.set(ticket, { ownership: now });
      // 旧证据立刻作废：新核验开始的那一刻，上一份 verified 就不再是"当前证据"
      currentTicket = ticket;
      registered = null;
      state = { kind: 'unknown', reason: 'loading' };
      return ticket;
    },

    settleVerification(ticket, outcome) {
      return settle(ticket, (was, now) => {
        if (outcome.status === 'UNSUPPORTED') return { kind: 'unknown', reason: 'demo' };
        return evaluateSnapshot(was, outcome, now);
      });
    },

    rejectVerification(ticket, error) {
      return settle(ticket, (was, now) => {
        const drift = ownershipDrift(was, now);
        // 归属已经变了：这次失败说的是**旧**工作区，不能拿它给新工作区定性
        if (drift !== null) return { kind: 'unknown', reason: drift };
        return { kind: 'unknown', reason: reasonOfError(error) };
      });
    },

    invalidate(reason) {
      return { status: 'applied', state: dropEvidence(reason) };
    },

    verifiedForWrite() {
      if (state.kind !== 'verified' || registered === null) return null;
      const now = copyOwnership(host.ownership());
      const drift = evidenceDrift(registered.ownership, now);
      if (drift !== null) {
        // **当场作废**：只回 null 而把证据留着，等于给旧证据留了"下次还能用"的后门
        dropEvidence(drift);
        return null;
      }
      // 导出冻结副本：调用方改不动，也就无法把改过的集合再喂回系统
      return Object.freeze({
        workspaceKey: registered.workspaceKey,
        ids: Object.freeze([...registered.ids]) as readonly string[],
      });
    },
  };
}

/* ------------------------------------------------------------------ *
 * 6. 只读查询辅助
 * ------------------------------------------------------------------ */

/**
 * 当前状态是否"持有看起来完整的证据"。
 *
 * **不是**写入门禁，也不读宿主归属、不作废任何东西：它只回答"状态机认为自己有证据吗"。
 * 真正的可信集合只能从 `verifiedForWrite()` 拿——那个出口会复核并自行失效。
 */
export function hasVerifiedEvidence(state: VerifiedState): boolean {
  return state.kind === 'verified' && isSnapshotKey(state.workspaceKey) && state.ids.length > 0;
}
