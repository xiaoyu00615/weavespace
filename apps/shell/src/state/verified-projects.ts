/**
 * DR01 · Verified Projects 可信成员集合状态机（TASK-3E-3）
 *
 * 唯一职责：回答一个问题——**此刻能不能把一份 Host 快照当作"可信成员集合"**。
 * 纯状态机 + 窄端口，不含 HTTP、不含 React、不碰存储、不删标记。
 *
 * 三条不可让渡的原则：
 * 1. **可信度不足 ≠ 项目已不存在**。拿不到证据就是 `unknown`，绝不是"空集合"；
 * 2. **证据失效不可逆**：一旦作废，只有一次新的有效核验能恢复 `verified`，
 *    旧快照不能因为"key 又变回来了"自动复活；
 * 3. **旧请求不得修改不属于它的工作区状态**：迟到结果按票据归属丢弃，
 *    被后来者取代的请求连状态都不许碰。
 *
 * 与既有模块的边界：
 * - 输入来自 Client 协议层（`workspaceSnapshot()`）——本模块**不**重新解析 HTTP，
 *   只补业务语义（归属、成员一致、空工作区矛盾）与关键输入守卫；
 * - 输出经 `toVerifiedProjects()` 交给 `aliveForWrite()`（`unsaved-mark-runtime.ts`
 *   完全冻结），计划层据此在 `trusted` / `unknown` 之间分流；
 * - 引用隔离：任何对外对象都是**新构造**的，调用方改返回的数组不会污染内部证据。
 *
 * 设计依据：`docs/evidence/…/task3e-identity-projects-contract-design.md` §7–§11
 * （独立提交 `34998b9`）；与当前已验收契约的差异记录在交付报告 §16。
 */
import type {
  WorkspaceMode,
  WorkspaceSnapshot,
  WorkspaceSnapshotOutcome,
} from '../client/client-api.ts';
import { WorkspaceSnapshotError } from '../client/client-api.ts';
import { isWorkspaceKey } from './workspace-persistence.ts';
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
  /** 客户端身份正处于待同步窗口。 */
  | 'identity-pending'
  /** Host 有结构变更事务在途：这份快照属于"正在变"的状态。 */
  | 'mutating'
  /** 请求在途时工作区归属变了（代次 / 身份修订号推进）。 */
  | 'stale'
  /** 当前工作区摘要与发起核验时不同。 */
  | 'workspace-changed'
  /** 快照成员集合与客户端项目列表不一致（缺项 / 多项 / 重复）。 */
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
 * - `ticket id`：本模块内部的核验代次。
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

/** 一次核验的票据：发起时的归属快照 + 内部序号。 */
export interface VerificationTicket {
  readonly id: number;
  /** 发起那一刻的归属（按值拷贝，不受后续变化影响）。 */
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
}

/* ------------------------------------------------------------------ *
 * 3. 输入守卫
 * ------------------------------------------------------------------ */

/** 与 `packages/project-registry/config.ts` 的 `PROJECT_ID_RE` 一字不差。 */
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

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

/** 顺序无关的集合比较：长度相同 + 两两包含（重复会让长度对不上）。 */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(right);
  return left.every((id) => set.has(id));
}

function isSafeRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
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
  ticket: VerificationTicket,
  now: ClientWorkspaceOwnership,
): VerifiedUnknownReason | null {
  const was = ticket.ownership;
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
  if (!sameIds(now.projectIds, was.projectIds)) return 'membership-mismatch';
  return null;
}

/**
 * 快照是否具备"可信成员集合"资格（§6.1 的 14 条）。
 *
 * 任一条件不满足都返回 `unknown` 的具体理由——**绝不**退化成空集合。
 */
function evaluateSnapshot(
  ticket: VerificationTicket,
  snapshot: WorkspaceSnapshot,
  now: ClientWorkspaceOwnership,
): VerifiedState {
  const drift = ownershipDrift(ticket, now);
  if (drift !== null) return { kind: 'unknown', reason: drift };

  if (now.mode !== 'live') return { kind: 'unknown', reason: 'demo' };
  if (now.workspaceMode !== 'multi') return { kind: 'unknown', reason: 'legacy' };
  if (now.identityPending) return { kind: 'unknown', reason: 'identity-pending' };

  // 协议层已经校验过一遍；这里仍重查关键结构，因为状态机的证据一旦登记就会被
  // 当作"成员集合真相"使用，不能只信上游的类型标注。
  if (snapshot.status !== 'APPLIED') return { kind: 'unknown', reason: 'invalid-shape' };
  if (snapshot.workspaceMode !== 'multi') return { kind: 'unknown', reason: 'invalid-shape' };
  if (snapshot.mutating !== false) return { kind: 'unknown', reason: 'mutating' };
  if (snapshot.workspaceKey === null) return { kind: 'unknown', reason: 'identity-null' };
  if (!isWorkspaceKey(snapshot.workspaceKey)) return { kind: 'unknown', reason: 'invalid-shape' };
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
  if (!sameIds(ids, now.projectIds)) return { kind: 'unknown', reason: 'membership-mismatch' };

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

export function createVerifiedProjectsMachine(host: VerifiedProjectsHost): VerifiedProjectsMachine {
  let state: VerifiedState = { kind: 'absent' };
  /** 当前有权结算的票据序号；`null` 表示没有在途请求（或被显式失效了）。 */
  let currentTicket: number | null = null;
  let sequence = 0;
  /** 已结算过的票据：**一次性**，重复结算不得覆盖已产生的状态。 */
  const settled = new WeakSet<VerificationTicket>();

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

  /**
   * 票据结算的统一入口。
   *
   * 顺序不可交换：
   * 1. 已结算过 → 直接忽略（一次票据只有一次话语权）；
   * 2. 不是当前票据 → **一个字段都不改**（被后来者取代的旧请求无权改状态）；
   * 3. 是当前票据 → 先摘牌再求值，避免求值过程中的重入把同一张票据结两次。
   */
  const settle = (
    ticket: VerificationTicket,
    decide: (now: ClientWorkspaceOwnership) => VerifiedState,
  ): SettleOutcome => {
    if (settled.has(ticket)) return { status: 'ignored', why: 'already-settled' };
    settled.add(ticket);
    if (currentTicket !== ticket.id) return { status: 'ignored', why: 'stale-ticket' };
    currentTicket = null;
    state = decide(copyOwnership(host.ownership()));
    return { status: 'applied', state: snapshotState() };
  };

  return {
    state: snapshotState,

    beginVerification() {
      sequence += 1;
      const ticket: VerificationTicket = {
        id: sequence,
        ownership: copyOwnership(host.ownership()),
      };
      // 旧证据立刻作废：新核验开始的那一刻，上一份 verified 就不再是"当前证据"
      currentTicket = ticket.id;
      state = { kind: 'unknown', reason: 'loading' };
      return ticket;
    },

    settleVerification(ticket, outcome) {
      return settle(ticket, (now) => {
        if (outcome.status === 'UNSUPPORTED') return { kind: 'unknown', reason: 'demo' };
        return evaluateSnapshot(ticket, outcome, now);
      });
    },

    rejectVerification(ticket, error) {
      return settle(ticket, (now) => {
        const drift = ownershipDrift(ticket, now);
        // 归属已经变了：这次失败说的是**旧**工作区，不能拿它给新工作区定性
        if (drift !== null) return { kind: 'unknown', reason: drift };
        return { kind: 'unknown', reason: reasonOfError(error) };
      });
    },

    invalidate(reason) {
      // 摘牌 + 改状态是同一个同步片段：期间不可能有结算插进来把旧证据写回去
      currentTicket = null;
      state = { kind: 'unknown', reason };
      return { status: 'applied', state: snapshotState() };
    },
  };
}

/* ------------------------------------------------------------------ *
 * 6. 与 aliveForWrite 的适配
 * ------------------------------------------------------------------ */

/**
 * 适配所需的当前客户端归属（`aliveForWrite` 的输入是它的子集）。
 *
 * 刻意与 `ClientWorkspaceOwnership` 分开：这里要的是"界面此刻的事实"，
 * 不需要代次（代次只用来判票据归属）。
 */
export interface CurrentWorkspaceIdentity {
  mode: 'live' | 'demo';
  workspaceMode: WorkspaceMode;
  workspaceKey: string | null;
  identityPending: boolean;
  /** 当前项目列表的 id（顺序无关）。 */
  projectIds: readonly string[];
}

/**
 * 状态 → `VerifiedProjects | null`。
 *
 * 只有"六项全对"才导出一份可信集合；任何一项不符就返回 `null`，让 `aliveForWrite`
 * 走 `unknown` 分支（计划层随之拒绝，而不是把历史标记当"已移除"丢掉）。
 *
 * 返回的 `ids` 是**新数组**：调用方（例如计划层把它塞进 Set）改不到内部证据。
 */
export function toVerifiedProjects(
  state: VerifiedState,
  current: CurrentWorkspaceIdentity,
): VerifiedProjects | null {
  if (state.kind !== 'verified') return null;
  if (current.mode !== 'live') return null;
  if (current.workspaceMode !== 'multi') return null;
  if (current.identityPending) return null;
  if (!isWorkspaceKey(state.workspaceKey)) return null;
  if (current.workspaceKey !== state.workspaceKey) return null;
  if (!sameIds(state.ids, current.projectIds)) return null;
  return { workspaceKey: state.workspaceKey, ids: [...state.ids] };
}
