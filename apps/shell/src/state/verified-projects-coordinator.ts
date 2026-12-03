/**
 * DR01 · 可信成员集合的**接线编排**（TASK-3E-4）
 *
 * 这个模块只做一件事：把"业务操作的生命周期"接到"状态机的核验票据"上。
 * 它**不是**第二套状态机——可信度规则一条都不在这里（全在 `verified-projects.ts`），
 * 标记规划与写入也不在这里（全在 `unsaved-mark-*`）。
 *
 * ## 为什么需要它
 *
 * 状态机能回答"这份快照能不能当证据"，但它不知道"这次核验是被哪个业务操作触发的、
 * 那个操作还算不算数"。如果把这层判断塞进 Provider，就只能靠源码字符串断言，
 * 而"旧业务迟到完成不得为新工作区开启核验"恰恰是最需要被真正演一遍的性质。
 *
 * ## 两层归属（不可混淆）
 *
 * | 层 | 归属载体 | 回答的问题 | 不成立时 |
 * |---|---|---|---|
 * | 业务操作 | `BusinessTicket{mode, epoch, id}` | 这个**完成结果**还有资格发起核验吗？ | 不核验，直接丢弃 |
 * | 状态机票据 | `VerificationTicket`（对状态机内部是对象身份） | 这次**已发出的请求**还能登记证据吗？ | 结算被 `ignored`，一个字段都不改 |
 *
 * 两层都必须成立：有票据不代表业务仍归属当前工作区（旧工作区的快照照样能拿票据），
 * 业务仍归属也不代表状态机票据没过期（期间可能又发起了一次核验）。
 *
 * ## 并发策略（任务书 §6.2 / §9.4 要求"明确说明"）
 *
 * - **在途计数**：`beginOperation()` 让计数 +1，`settleOperation()` 让计数 −1；
 *   只要还有别的成员操作在途，**先结束的那个不核验**（把机会让给最后一个）。
 *   因此"两项成员操作重叠时，较早结束的那个"不会提前把整个成员集合标成可信。
 * - **序号取代**：每次 `beginOperation()` 递增序号；一次结算如果发现**更晚的操作
 *   已经结算过**，它的结果属于被取代的结构，直接丢弃（不 invalidate、不核验）。
 * - **同一票据只结算一次**：重复结算返回 `duplicate`，不重复递减计数、不重复核验。
 * - **核验并发**：允许两个核验同时在途（第二个 `beginVerification()` 会让第一个的
 *   票据失效，第一个的结算被 `ignored`）。这是状态机本来就有的语义，这里不另造队列。
 *
 * ## 不做的事
 *
 * 不调 fetch（快照请求由 Provider 注入）、不解析 HTTP、不持有成员集合、不改
 * workspaceKey / 项目列表、不自动重试、不碰标记存储、不改变 Host 业务结果。
 */
import type { WorkspaceMode, WorkspaceSnapshotOutcome } from '../client/client-api.ts';
import type { VerifiedProjects } from './unsaved-mark-runtime.ts';
import type { AddMutationReport, ResyncMutationReport } from './add-project.ts';
import type { RemoveMutationReport } from './remove-project.ts';
import type { ClientMode } from './types.ts';
import type {
  VerifiedProjectsMachine,
  VerifiedState,
  VerifiedUnknownReason,
} from './verified-projects.ts';

/** 会改变（或可能改变）成员集合的业务入口。 */
export type OperationKind = 'connect' | 'add' | 'remove' | 'resync' | 'switch-mode';

/**
 * 业务层看到的实时归属。
 *
 * 刻意**只**包含"发起核验的资格"需要的维度：
 * - 不含 `identityRevision`：合法操作自己会更新摘要（`keyApplier` 推进修订号），
 *   把它算进业务归属会把正常的添加/移除误判成"工作区被换掉"；
 * - 不含 `projectIds`：成员集合的变化正是这些操作**要**产生的结果，
 *   集合比较属于状态机（登记证据时比、正式出口再比），不在这里做。
 */
export interface BusinessOwnership {
  mode: 'live' | 'demo';
  workspaceMode: WorkspaceMode;
  workspaceKey: string | null;
  /** 加载代次（`createLoadEpoch()`）：切模式 / 重连 / 换工作区都会推进。 */
  epoch: number;
  /** 身份正在同步（`gate.identityPending()`）：此刻不适合建立证据。 */
  identityPending: boolean;
}

/**
 * 一次业务操作的归属票据。
 *
 * `mode` + `epoch` 是**发起时**的副本：只要期间发生过切模式或代次推进，这张票据
 * 就不再有权为新工作区发起核验。`id` 是单调序号，用来识别"被更晚的操作取代"。
 */
export interface BusinessTicket {
  readonly id: number;
  readonly kind: OperationKind;
  readonly mode: 'live' | 'demo';
  readonly epoch: number;
}

/** 没有发起核验的原因（结构化，禁止用文案匹配）。 */
export type VerificationSkipReason =
  /** 业务票据不再属于当前工作区（切模式 / 重连 / 换代次）。 */
  | 'not-current'
  /** 已经有更晚的业务操作结算过：这次完成结果属于被取代的结构。 */
  | 'superseded'
  /** 还有别的成员操作在途：让最后一个结束的操作去核验。 */
  | 'operation-pending'
  /** Demo：没有 Host，也就没有成员集合。 */
  | 'demo'
  /** Legacy：没有项目集合可言。 */
  | 'legacy'
  /** 身份正在同步：此刻建立证据没有意义（状态机也会拒绝）。 */
  | 'identity-pending'
  /** 同一张票据重复结算。 */
  | 'duplicate'
  /** 这次回调没有对应的在途业务票据（例如本地阻断路径根本没领票）。 */
  | 'no-operation'
  /** 调用方明确表示"这次不要核验"（例如 registered-unsynced / 结果未知）。 */
  | 'not-requested'
  /** 核验被更晚的核验取代（状态机返回 `ignored`）。 */
  | 'replaced';

export type VerificationReport =
  | {
      status: 'verified';
      workspaceKey: string;
      ids: readonly string[];
      revision: number;
    }
  | { status: 'unknown'; reason: VerifiedUnknownReason }
  | { status: 'skipped'; why: VerificationSkipReason };

export interface VerifiedProjectsCoordinatorHost {
  /** 已验收的状态机实例（Provider 生命周期内唯一一个）。 */
  readonly machine: VerifiedProjectsMachine;
  /** 实时业务归属（读 `stateRef` / `loadEpoch` / `gate`，绝不用渲染快照）。 */
  ownership(): BusinessOwnership;
  /** 单次原子快照请求（Provider 注入 `liveClient.workspaceSnapshot()`）。 */
  snapshot(): Promise<WorkspaceSnapshotOutcome>;
  /** 有效证据产生后重新排程自动保存（Provider 注入 `autosave.schedule()`）。 */
  schedule(): void;
}

export interface VerifiedProjectsCoordinator {
  /** 业务操作开始：计数 +1、序号 +1，并捕获发起时的归属。 */
  beginOperation(kind: OperationKind): BusinessTicket;
  /**
   * 业务操作收敛（成功 / 失败 / 取消 / 结果未知都要调用）。
   *
   * `verify: false` 表示"这次不要建立证据"（成员变更可能尚未在 Host 侧收敛）。
   * 只有**最后一个**在途操作、且票据仍归属当前工作区时才会真的发一次快照请求。
   */
  settleOperation(ticket: BusinessTicket, options?: { verify?: boolean }): Promise<VerificationReport>;
  /**
   * 立即核验一次（connect 完成、模式切换提交/中止之后用）。
   *
   * 它自己生成一张一次性票据：调用时刻的归属就是判据，不看任何历史缓存。
   */
  verifyNow(): Promise<VerificationReport>;
  /** 显式失效：清证据 + 摘牌（旧票据从此无权改状态）。 */
  invalidate(reason: VerifiedUnknownReason): void;
  /** 唯一的可信集合读取出口（转调状态机，含实时复核与当场作废）。 */
  verifiedForWrite(): VerifiedProjects | null;
  /** 诊断视图（**不是**写入凭据）。 */
  state(): VerifiedState;
  /** 在途业务操作数（诊断 / 测试用）。 */
  pendingOperations(): number;
}

const SKIP = (why: VerificationSkipReason): VerificationReport => ({ status: 'skipped', why });

export function createVerifiedProjectsCoordinator(
  host: VerifiedProjectsCoordinatorHost,
): VerifiedProjectsCoordinator {
  let sequence = 0;
  /** 在途业务操作数：> 0 时不允许建立新证据。 */
  let pending = 0;
  /** 已结算过的最大序号：更早的完成结果一律视为"被取代"。 */
  let settled = 0;
  /** 一次性票据（重复结算不得重复递减计数）。 */
  const done = new WeakSet<BusinessTicket>();

  /**
   * 业务层此刻能不能发起核验。
   *
   * 与状态机 `evaluateSnapshot` 的重复检查**不是**冗余：这里是为了**不发请求**
   * （Demo / Legacy / 身份未稳时压根不该打 `/api/workspace/state`），
   * 状态机那侧是为了**不信脏数据**。两边判据同向，但目的不同。
   */
  const eligibility = (): VerificationSkipReason | null => {
    const now = host.ownership();
    if (now.mode !== 'live') return 'demo';
    if (now.workspaceMode !== 'multi') return 'legacy';
    if (now.identityPending) return 'identity-pending';
    return null;
  };

  /** 票据是否仍归属当前工作区（只比 mode + epoch：合法操作自己会改摘要）。 */
  const ticketCurrent = (ticket: BusinessTicket): boolean => {
    const now = host.ownership();
    return now.mode === ticket.mode && now.epoch === ticket.epoch;
  };

  const reportOf = (
    settledOutcome: ReturnType<VerifiedProjectsMachine['settleVerification']>,
  ): VerificationReport => {
    if (settledOutcome.status === 'ignored') return SKIP('replaced');
    const state = settledOutcome.state;
    if (state.kind === 'verified') {
      /*
       * 只有**真的**登记成功才重新排程：登记成功意味着 `verifiedForWrite()` 现在
       * 能导出集合，下一次自动保存就会把标记写下去。被忽略 / unknown 都不排程——
       * 那会让"这次没有证据"变成一次无意义的写入尝试。
       */
      host.schedule();
      return {
        status: 'verified',
        workspaceKey: state.workspaceKey,
        ids: [...state.ids],
        revision: state.revision,
      };
    }
    if (state.kind === 'unknown') return { status: 'unknown', reason: state.reason };
    return { status: 'unknown', reason: 'loading' };
  };

  /**
   * 真正发一次请求。
   *
   * 成功与异常**都必须结算**：抛出的异常如果不结算，票据会一直挂在状态机里，
   * 后续每次 `beginVerification()` 都要把它挤掉，状态会长期停在 `loading`。
   */
  const runVerification = async (): Promise<VerificationReport> => {
    const ticket = host.machine.beginVerification();
    let outcome: WorkspaceSnapshotOutcome;
    try {
      outcome = await host.snapshot();
    } catch (error) {
      return reportOf(host.machine.rejectVerification(ticket, error));
    }
    return reportOf(host.machine.settleVerification(ticket, outcome));
  };

  const verifyIfAllowed = async (): Promise<VerificationReport> => {
    const blocked = eligibility();
    if (blocked !== null) return SKIP(blocked);
    return runVerification();
  };

  return {
    beginOperation(kind) {
      sequence += 1;
      pending += 1;
      const now = host.ownership();
      return Object.freeze({
        id: sequence,
        kind,
        mode: now.mode,
        epoch: now.epoch,
      });
    },

    async settleOperation(ticket, options) {
      if (done.has(ticket)) return SKIP('duplicate');
      done.add(ticket);
      pending = Math.max(0, pending - 1);

      /*
       * 先看"有没有被更晚的操作取代"，再看归属与在途计数。
       *
       * 顺序有意义：被取代的旧结果连"不核验"都不该影响别人——它必须彻底沉默
       * （不 invalidate、不排程、不改任何状态），所以这里直接返回。
       */
      const previous = settled;
      settled = Math.max(settled, ticket.id);
      if (ticket.id < previous) return SKIP('superseded');
      if (!ticketCurrent(ticket)) return SKIP('not-current');
      if (pending > 0) return SKIP('operation-pending');
      if (options?.verify === false) return SKIP('not-requested');
      return verifyIfAllowed();
    },

    async verifyNow() {
      return verifyIfAllowed();
    },

    invalidate(reason) {
      host.machine.invalidate(reason);
    },

    verifiedForWrite() {
      return host.machine.verifiedForWrite();
    },

    state() {
      return host.machine.state();
    },

    pendingOperations() {
      return pending;
    },
  };
}

/* ------------------------------------------------------------------ *
 * 7. 业务链桥接（Provider 只调这里，规则只有一份实现）
 * ------------------------------------------------------------------ */

/**
 * 五条业务链的"什么时候失效 / 什么时候核验"策略。
 *
 * 为什么单独抽出来：这些判断如果写在 `DocumentActionsContext.tsx` 里，就无法被
 * `node:test` 驱动（`.tsx` 不能被 import），只能靠源码字符串断言——
 * 而"添加失败后不该核验""移除结果未知时不该核验""两项成员操作重叠时谁核验"
 * 恰恰是最需要被真实演一遍的性质。**规则只有这一份实现，Provider 只做转发。**
 */
export interface WorkspaceVerificationBridge {
  /** 连接开始：**代次必须先推进**，否则票据一到手就过期。 */
  beginConnect(): BusinessTicket;
  /** 连接收敛：只有"确实连上且是 Multi"才核验。 */
  settleConnect(
    ticket: BusinessTicket,
    connected: { workspaceMode: WorkspaceMode } | null,
  ): Promise<VerificationReport>;

  /** 添加：真实 pick 请求之前。 */
  beforeAdd(): void;
  /** 添加：收敛后（含异常、取消、零变更）。 */
  afterAdd(report: AddMutationReport): Promise<VerificationReport>;

  /** 只读重新同步：开始实际读取之前。 */
  beforeResync(): void;
  afterResync(report: ResyncMutationReport): Promise<VerificationReport>;

  /** 移除：真实 remove 请求之前（本地阻断 / Demo 等零提交路径不会走到这里）。 */
  beforeRemove(projectId: string): void;
  afterRemove(report: RemoveMutationReport): Promise<VerificationReport>;

  /** 模式切换：租约到手（同步作废旧证据，不等最终提交）。 */
  onModeLease(): void;
  /** 模式切换终态：demo 标成 demo；live 成功 / 中止都尝试一次新核验。 */
  afterModeSwitch(
    mode: ClientMode,
    status: 'switched' | 'aborted' | 'blocked',
  ): Promise<VerificationReport | null>;

  /** 唯一可信集合出口（转调状态机）。 */
  verifiedForWrite(): VerifiedProjects | null;
  /** 显式失效（工作区切换 / 重连 / 身份待同步等外部事件）。 */
  invalidate(reason: VerifiedUnknownReason): void;
  /** 诊断。 */
  state(): VerifiedState;
  pendingOperations(): number;
}

/** 添加入口是否具备核验资格（§8.3 结果矩阵）。 */
export function shouldVerifyAfterAdd(report: AddMutationReport): boolean {
  const result = report.result;
  if (result === null) return false;
  if (result.kind === 'applied') {
    // 三个副作用都成功才算"同步完整"：`applied` 本身不代表摘要已经落定（§8.4）
    return report.projectsSynced && report.rootSynced && report.identitySynced;
  }
  // 取消 / 明确零变更：此前已经失效过，这里是为了**恢复活性**，不是重试添加
  return result.kind === 'cancelled' || result.kind === 'rejected';
}

/** resync 是否具备核验资格（§10：`ok:true` 不等于身份同步成功）。 */
export function shouldVerifyAfterResync(report: ResyncMutationReport): boolean {
  return (
    report.result !== null &&
    report.result.ok &&
    report.projectsSynced &&
    report.rootsSynced &&
    report.identitySynced
  );
}

/** 移除是否具备核验资格（§9.2 / §9.3）。 */
export function shouldVerifyAfterRemove(report: RemoveMutationReport): boolean {
  const result = report.result;
  if (result === null) return false;
  if (result.kind === 'removed') {
    // 身份没落定（pending / stale）就还没有"新集合"可言，保持 unknown
    return report.identitySynced;
  }
  // 明确零变更：一次核验恢复活性
  return result.kind === 'failed' || result.kind === 'unsupported';
}

export function createWorkspaceVerificationBridge(
  coordinator: VerifiedProjectsCoordinator,
): WorkspaceVerificationBridge {
  /** 在途业务票据：三类成员操作各一份（同一操作只结算一次）。 */
  let addTicket: BusinessTicket | null = null;
  let resyncTicket: BusinessTicket | null = null;
  const removeTickets = new Map<string, BusinessTicket>();

  /** 领新票据前先把漏结算的旧票据收掉：否则业务计数会永久 +1。 */
  const replace = (
    previous: BusinessTicket | null,
  ): void => {
    if (previous !== null) void coordinator.settleOperation(previous, { verify: false });
  };

  return {
    beginConnect() {
      return coordinator.beginOperation('connect');
    },

    settleConnect(ticket, connected) {
      return coordinator.settleOperation(ticket, {
        verify: connected !== null && connected.workspaceMode === 'multi',
      });
    },

    beforeAdd() {
      replace(addTicket);
      addTicket = coordinator.beginOperation('add');
      coordinator.invalidate('mutating');
    },

    afterAdd(report) {
      const ticket = addTicket;
      addTicket = null;
      if (ticket === null) return Promise.resolve(SKIP('no-operation'));
      return coordinator.settleOperation(ticket, { verify: shouldVerifyAfterAdd(report) });
    },

    beforeResync() {
      replace(resyncTicket);
      resyncTicket = coordinator.beginOperation('resync');
      coordinator.invalidate('mutating');
    },

    afterResync(report) {
      const ticket = resyncTicket;
      resyncTicket = null;
      if (ticket === null) return Promise.resolve(SKIP('no-operation'));
      return coordinator.settleOperation(ticket, { verify: shouldVerifyAfterResync(report) });
    },

    beforeRemove(projectId) {
      replace(removeTickets.get(projectId) ?? null);
      removeTickets.set(projectId, coordinator.beginOperation('remove'));
      coordinator.invalidate('mutating');
    },

    afterRemove(report) {
      const ticket = removeTickets.get(report.projectId);
      if (ticket === undefined) return Promise.resolve(SKIP('no-operation'));
      removeTickets.delete(report.projectId);
      return coordinator.settleOperation(ticket, { verify: shouldVerifyAfterRemove(report) });
    },

    onModeLease() {
      coordinator.invalidate('stale');
    },

    afterModeSwitch(mode, status) {
      if (status === 'blocked') return Promise.resolve(null);
      if (status === 'switched' && mode === 'demo') {
        // Demo 没有 Host：只标注理由，绝不发快照请求
        coordinator.invalidate('demo');
        return Promise.resolve(null);
      }
      // Live 切换成功 = 加载已完成；中止 = 原工作区仍可能有效 → 用**新的**核验恢复活性
      return coordinator.verifyNow();
    },

    verifiedForWrite() {
      return coordinator.verifiedForWrite();
    },

    invalidate(reason) {
      coordinator.invalidate(reason);
    },

    state() {
      return coordinator.state();
    },

    pendingOperations() {
      return coordinator.pendingOperations();
    },
  };
}
