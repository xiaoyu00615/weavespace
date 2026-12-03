/**
 * DR01 · 可信成员集合的**接线编排**（TASK-3E-4 / R1 收口）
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
 * ## 三层归属（不可混淆）
 *
 * | 层 | 归属载体 | 回答的问题 | 不成立时 |
 * |---|---|---|---|
 * | 业务操作 | `BusinessTicket`（**对象身份** + 实例私有记录） | 这个**完成结果**还有资格发起核验吗？ | 不核验，直接丢弃 |
 * | 收敛批次 | 代次隔离的在途集合 + 未知结果污染位 | 还有没有同代次的操作没收敛？ | 不核验（`operation-pending` / `unconverged`） |
 * | 状态机票据 | `VerificationTicket`（对状态机内部是对象身份） | 这次**已发出的请求**还能登记证据吗？ | 结算被 `ignored`，一个字段都不改 |
 *
 * 三层都必须成立：有票据不代表业务仍归属当前工作区（旧工作区的快照照样能拿票据）；
 * 业务仍归属也不代表没有同代次的操作还在途；都不在途也不代表上一批的未知结果
 * 已经被消除。
 *
 * ## R1 修掉的四个真实缺陷（对应复审 DR01–DR04）
 *
 * 1. **连接自身的合法模式变化被当成过期**：`beginConnect` 在 Demo 下捕获
 *    `mode='demo'`，而 `connectOnce` 会合法地把模式推进到 `live`，结算时按
 *    "发起时模式"比较就永远不相等。现在业务票据区分**发起归属**与**合法终态归属**
 *    （`OperationTerminal`），只有 `connect` / `switch-mode` 允许改模式，
 *    且代次仍必须是同一个（外部切模式 / 重连都会推进代次，照样判定过期）。
 * 2. **单一 `resyncTicket` 槽位**：两条并发 resync 会互相消费对方的票据，
 *    后完成的那个拿到别人的报告。现在票据由**该次操作的局部作用域**持有，
 *    桥接层不再有任何"当前票据"槽位。
 * 3. **全局 `pending` / `settled` 计数**：旧代次的在途操作会阻塞当前代次的核验；
 *    而"按启动序号拒绝最后完成的那个"会把一个合法的收敛结果机械丢掉。
 *    现在在途集合按**代次隔离**，且不再用启动序号判定取代关系。
 * 4. **`verifyNow` 绕过在途限制**：模式切换 / 重命名后的核验不受业务在途约束。
 *    现在所有核验入口共用同一个资格判定。
 *
 * ## 并发策略（任务书 §6.2 / §9.4 要求"明确说明"）
 *
 * - **代次隔离**：在途集合只统计"发起代次 == 当前代次"的票据；旧代次的完成既
 *   不阻塞当前代次，也不改动当前代次的活动集合（不变量 1、2）。
 * - **最后收敛者核验**：某个操作收敛时，如果同代次还有别的操作在途，它不核验；
 *   最后一个收敛的操作核验（不变量 3、4）。**与完成顺序无关**：无论 A 先结束
 *   还是 B 先结束，都是"最后那个"拿到核验资格（不变量 5）。
 * - **未知结果污染**：同代次里有操作以"Host 侧结果未知 / 同步不完整"收敛时，
 *   整批标记为 `unconverged`，此后本代次内任何核验都被拒绝——不能因为同批次
 *   另一个操作正常收敛，就推断 Host 侧已经没有未完成的事务（§6.1）。
 *   清除只允许**新发起的完整重读**（connect / resync）：它必须在污染记录之后
 *   开始，否则"在旧操作尚未收敛时就开始的 resync"会被误当成了消除不确定性的证据。
 * - **一次性票据**：同一张票据只结算一次；重复结算返回 `duplicate`，不改计数、
 *   不核验、不影响别的操作。
 * - **对象身份**：伪造 / 复制 / 跨实例的票据在私有记录里查不到，一律
 *   `unknown-ticket`，不比较数字编号。
 * - **核验并发**：允许两个核验同时在途（第二个 `beginVerification()` 会让第一个的
 *   票据失效，第一个的结算被 `ignored`）。这是状态机本来就有的语义，这里不另造队列。
 *
 * ## 不做的事
 *
 * 不调 fetch（快照请求由 Provider 注入）、不解析 HTTP、不持有成员集合、不改
 * workspaceKey / 项目列表、不自动重试、不轮询、不碰标记存储、不改变 Host 业务结果。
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
 * 允许"自己把模式改掉"的操作类型。
 *
 * 只有这两条链会合法地改变模式：连接（Demo → Live）与模式切换（任一方向）。
 * 添加 / 移除 / 只读重读都不许声明终态模式与发起模式不同——否则任何一次业务
 * 都可以借着"终态归属"把自己搬到一个它从未参与的工作区上。
 */
const MODE_TRANSITION_KINDS: ReadonlySet<OperationKind> = new Set<OperationKind>([
  'connect',
  'switch-mode',
]);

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
 * 一次业务操作的归属票据（对外只是一张不透明的只读凭据）。
 *
 * `mode` + `epoch` 是**发起时**的副本；`id` 只用于诊断与测试断言，
 * **绝不**参与"谁有资格结算"的判定——那由实例私有的 `QuestionRecord` 决定。
 */
export interface BusinessTicket {
  readonly id: number;
  readonly kind: OperationKind;
  readonly mode: 'live' | 'demo';
  readonly epoch: number;
}

/** 实例私有的票据记录：结算只读这里，不读票据上那份对外副本。 */
interface TicketRecord {
  readonly kind: OperationKind;
  readonly mode: 'live' | 'demo';
  readonly epoch: number;
  /** 发起时的污染序号：判定"这次操作是不是污染之后新发起的完整重读"。 */
  readonly taintAt: number;
  settled: boolean;
}

/**
 * 业务操作**合法落地**之后的归属。
 *
 * 缺省值 = 发起时的归属（绝大多数操作不改变模式与代次）。只有模式切换需要显式
 * 声明：它先租约（推进代次）、再提交（再推进一代）、然后才加载完成。
 */
export interface OperationTerminal {
  mode?: 'live' | 'demo';
  /** 本次操作合法推进到的代次；必须 ≥ 发起时代次。 */
  epoch?: number;
}

/** 没有发起核验的原因（结构化，禁止用文案匹配）。 */
export type VerificationSkipReason =
  /** 业务票据不再属于当前工作区（切模式 / 重连 / 换代次 / 外部取消）。 */
  | 'not-current'
  /** 还有**同代次**的成员操作在途：让最后一个结束的操作去核验。 */
  | 'operation-pending'
  /** 本代次有操作以"Host 结果未知 / 同步不完整"收敛：证据不能建立。 */
  | 'unconverged'
  /** Demo：没有 Host，也就没有成员集合。 */
  | 'demo'
  /** Legacy：没有项目集合可言。 */
  | 'legacy'
  /** 身份正在同步：此刻建立证据没有意义（状态机也会拒绝）。 */
  | 'identity-pending'
  /** 同一张票据重复结算。 */
  | 'duplicate'
  /** 这张票据不是本实例发出的（伪造 / 复制 / 跨实例）。 */
  | 'unknown-ticket'
  /** 这次回调没有对应的在途业务票据（例如本地阻断路径根本没领票）。 */
  | 'no-operation'
  /** 调用方明确表示"这次不要核验"（例如 registered-unsynced）。 */
  | 'not-requested'
  /** 核验被更晚的核验取代（状态机返回 `ignored`）。 */
  | 'replaced'
  /** Provider / 编排实例已经销毁：旧异步结果不得再产生证据或排程。 */
  | 'disposed';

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

/** `settleOperation` 的选项：全部可选，缺省即"按发起归属核验"。 */
export interface SettleOperationOptions {
  /** `false` = 这次不要建立证据（成员变更可能尚未在 Host 侧收敛）。 */
  verify?: boolean;
  /** 本次操作**合法落地**之后的归属（缺省 = 发起时归属）。 */
  terminal?: OperationTerminal;
  /**
   * 这次操作的 Host 侧结果**没有收敛**（结果未知 / 同步不完整）。
   *
   * 一旦为真，本代次的核验资格被污染：同批次任何操作都不能建立证据，
   * 直到有一次**新发起**的完整重读（connect / resync）把不确定性消除。
   */
  unconverged?: boolean;
  /** 这次操作重新读取了完整 Host 状态：合法地清除污染（前提：污染早于本次发起）。 */
  rebuild?: boolean;
  /**
   * 开启核验前的**最后一道**外部取消判定（同步）。
   *
   * 只有在这之后才真的发请求：模式切换 / 连接都要等若干 await 才走到这里，
   * 期间"用户切走 / 换了工作区"只能在这一刻被观察到。返回 `true` 表示"确实已经取消"。
   */
  cancelled?: () => boolean;
}

export interface VerifiedProjectsCoordinator {
  /** 业务操作开始：领取一张只属于这次操作的票据（登记在途）。 */
  beginOperation(kind: OperationKind): BusinessTicket;
  /** 业务操作收敛（成功 / 失败 / 取消 / 结果未知都要调用，且必须带自己的票据）。 */
  settleOperation(ticket: BusinessTicket, options?: SettleOperationOptions): Promise<VerificationReport>;
  /** 立即核验一次（重命名之后用）。与其它入口共用同一套资格判定。 */
  verifyNow(): Promise<VerificationReport>;
  /** 显式失效：清证据 + 摘牌（旧票据从此无权改状态）。 */
  invalidate(reason: VerifiedUnknownReason): void;
  /** 唯一的可信集合读取出口（转调状态机，含实时复核与当场作废）。 */
  verifiedForWrite(): VerifiedProjects | null;
  /** 诊断视图（**不是**写入凭据）。 */
  state(): VerifiedState;
  /** 本代次在途业务操作数（诊断 / 测试用）。 */
  pendingOperations(): number;
  /** 本代次是否被"未知结果"污染（诊断 / 测试用）。 */
  tainted(): boolean;
  /** 销毁：此后任何异步结果都不再产生证据、不再排程。 */
  dispose(): void;
  /**
   * 重新挂载（`dispose()` 之后恢复活性）。
   *
   * 存在的理由：React StrictMode 会把 effect 跑成"挂载 → 卸载 → 挂载"，
   * 同一个实例必须能被重新激活，否则开发模式下第一次模拟卸载就会把编排器永久废掉。
   * 真正的卸载不会再调用它。
   */
  attach(): void;
}

const SKIP = (why: VerificationSkipReason): VerificationReport => ({ status: 'skipped', why });

export function createVerifiedProjectsCoordinator(
  host: VerifiedProjectsCoordinatorHost,
): VerifiedProjectsCoordinator {
  let sequence = 0;
  /** 在途业务票据（**对象身份**集合，按代次过滤后使用）。 */
  const active = new Set<BusinessTicket>();
  /** 票据私有记录：伪造 / 复制 / 跨实例的票据在这里查不到。 */
  const records = new WeakMap<BusinessTicket, TicketRecord>();
  /** 一次性标记：与 `records.settled` 重复，但保留可读性（同一票据只结算一次）。 */
  const settledOnce = new WeakSet<BusinessTicket>();
  /**
   * 未知结果污染。
   *
   * `serial` 每次记录污染都 +1：一次"完整重读"只有在发起时 `serial` 之后
   * **没有**再增长过，才有资格清除污染——这正好表达了
   * "在旧操作尚未收敛时就开始的 resync 不能当作消除不确定性的证据"。
   */
  let taintSerial = 0;
  let tainted = false;
  /** 污染属于哪一个代次：换代次之后旧的污染自然失效（新连接本身就是重读）。 */
  let taintEpoch = -1;
  let disposed = false;

  const epochNow = (): number => host.ownership().epoch;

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

  /**
   * 同代次在途操作数。
   *
   * 模式切换票据是"整份工作区"的操作：它的合法提交会推进代次，所以不能按
   * 发起代次过滤，否则它在提交之后就不再算在途，别的核验会插进来。
   */
  const pendingInScope = (): number => {
    const now = epochNow();
    let count = 0;
    for (const ticket of active) {
      const record = records.get(ticket);
      if (record === undefined) continue;
      if (record.kind === 'switch-mode' || record.epoch === now) count += 1;
    }
    return count;
  };

  const taintApplies = (): boolean => tainted && taintEpoch === epochNow();

  /**
   * 票据是否仍归属当前工作区。
   *
   * 只比 mode + epoch（合法操作自己会改摘要，`identityRevision` 不参与）。
   * 终态归属由本次操作自己声明，但**受类型约束**：只有连接与模式切换可以改模式，
   * 只有模式切换可以改代次（它的合法提交会推进一代）。
   */
  const ticketCurrent = (
    ticket: BusinessTicket,
    record: TicketRecord,
    terminal: OperationTerminal | undefined,
  ): boolean => {
    const wantMode = terminal?.mode ?? ticket.mode;
    const wantEpoch = terminal?.epoch ?? ticket.epoch;
    if (wantMode !== record.mode && !MODE_TRANSITION_KINDS.has(record.kind)) return false;
    if (wantEpoch !== record.epoch && record.kind !== 'switch-mode') return false;
    if (wantEpoch < record.epoch) return false;
    const now = host.ownership();
    return now.mode === wantMode && now.epoch === wantEpoch;
  };

  const reportOf = (
    settleOutcome: ReturnType<VerifiedProjectsMachine['settleVerification']>,
  ): VerificationReport => {
    if (settleOutcome.status === 'ignored') return SKIP('replaced');
    const state = settleOutcome.state;
    if (state.kind === 'verified') {
      /*
       * 只有**真的**登记成功才重新排程：登记成功意味着 `verifiedForWrite()` 现在
       * 能导出集合，下一次自动保存就会把标记写下去。被忽略 / unknown 都不排程——
       * 那会让"这次没有证据"变成一次无意义的写入尝试。
       *
       * 这里**只**排程标记通道的"因为有了新证据"那一次；布局保存的排程由
       * `createWorkspaceKeyApplier` 独立完成，与本函数无关（§9.3）。
       */
      if (!disposed) host.schedule();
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
      if (disposed) return SKIP('disposed');
      return reportOf(host.machine.rejectVerification(ticket, error));
    }
    /*
     * 实例已经销毁（Provider 卸载）：这次响应属于一个已经不存在的工作区视图，
     * 一个字段都不能登记。票据早在 `dispose()` 里被摘掉了，这里只是不读它的结果。
     */
    if (disposed) return SKIP('disposed');
    return reportOf(host.machine.settleVerification(ticket, outcome));
  };

  /**
   * 所有核验入口的**唯一**资格判定（§7：禁止任何入口绕过业务在途限制）。
   */
  const verifyIfAllowed = async (): Promise<VerificationReport> => {
    if (disposed) return SKIP('disposed');
    const blocked = eligibility();
    if (blocked !== null) return SKIP(blocked);
    if (pendingInScope() > 0) return SKIP('operation-pending');
    if (taintApplies()) return SKIP('unconverged');
    return runVerification();
  };

  const recordTaint = (): void => {
    const epoch = epochNow();
    if (taintEpoch !== epoch) {
      // 换了代次：旧污染属于旧工作区，不能拿来判定新工作区
      taintEpoch = epoch;
      tainted = false;
    }
    tainted = true;
    taintSerial += 1;
  };

  return {
    beginOperation(kind) {
      sequence += 1;
      const now = host.ownership();
      const ticket: BusinessTicket = Object.freeze({
        id: sequence,
        kind,
        mode: now.mode,
        epoch: now.epoch,
      });
      records.set(ticket, {
        kind,
        mode: now.mode,
        epoch: now.epoch,
        taintAt: taintSerial,
        settled: false,
      });
      active.add(ticket);
      return ticket;
    },

    async settleOperation(ticket, options) {
      const record = records.get(ticket);
      // 伪造 / 复制 / 跨实例：私有记录里没有这张票据，一律没有话语权
      if (record === undefined) return SKIP('unknown-ticket');
      if (record.settled || settledOnce.has(ticket)) return SKIP('duplicate');
      record.settled = true;
      settledOnce.add(ticket);
      // 先摘牌：无论后面走哪个分支，这次操作都不再算"在途"
      active.delete(ticket);
      if (disposed) return SKIP('disposed');

      /*
       * 被取代 / 不属于当前工作区的完成结果必须**彻底沉默**：
       * 不 invalidate、不排程、不改任何状态，也不能污染当前代次的批次。
       */
      if (!ticketCurrent(ticket, record, options?.terminal)) return SKIP('not-current');

      if (options?.rebuild && tainted && record.taintAt === taintSerial) {
        /*
         * 这次操作是在**污染记录之后**新发起的完整重读：它看到的是 Host 的最新状态，
         * 可以消除不确定性。若期间又出现了新的污染（`taintSerial` 增长），
         * 说明它开始得太早，不能清除。
         */
        tainted = false;
      }
      if (options?.unconverged) recordTaint();

      if (options?.verify === false) {
        return SKIP(options?.unconverged ? 'unconverged' : 'not-requested');
      }
      if (pendingInScope() > 0) return SKIP('operation-pending');
      // 最后一道外部取消判定：只有在这之后才真的发请求
      if (options?.cancelled?.()) return SKIP('not-current');
      return verifyIfAllowed();
    },

    async verifyNow() {
      return verifyIfAllowed();
    },

    invalidate(reason) {
      if (disposed) return;
      host.machine.invalidate(reason);
    },

    verifiedForWrite() {
      return host.machine.verifiedForWrite();
    },

    state() {
      return host.machine.state();
    },

    pendingOperations() {
      return pendingInScope();
    },

    tainted() {
      return taintApplies();
    },

    dispose() {
      disposed = true;
      active.clear();
      /*
       * 摘掉在途核验票据并清掉证据：否则一个已经在路上的快照响应回来时，
       * 仍然会被登记成"可信成员集合"——那份证据属于一个已经消失的界面。
       */
      host.machine.invalidate('stale');
    },

    attach() {
      disposed = false;
    },
  };
}

/* ------------------------------------------------------------------ *
 * 7. 业务链桥接（Provider 只调这里，规则只有一份实现）
 * ------------------------------------------------------------------ */

/** 连接收敛时要知道的 Host 结果。 */
export interface ConnectResult {
  workspaceMode: WorkspaceMode;
}

/** 连接收敛时的可选外部条件（在真正开启核验之前再核对一次）。 */
export interface ConnectSettleOptions {
  /** 连接是否已经被取消（恢复流程被接管 / 代次推进）。 */
  cancelled?: () => boolean;
}

/**
 * 模式切换的**真实加载结果**（§7.2：不能只看 `outcome.status === 'switched'`）。
 *
 * `epoch` / `loaded` / `cancelled` 必须来自 `commit()` 里那次 `loadWorkspace` 的
 * 真实返回值：`outcome.status` 只说明"Host View 都归还成功了"，它对
 * "工作区数据有没有真的加载出来"一无所知。
 */
export interface ModeSwitchLoad {
  /** `commit()` 是否真的执行（`blocked` / 未提交 = false）。 */
  committed: boolean;
  /** 合法提交之后的加载代次（`loadEpoch.start()` 的返回值）。 */
  epoch: number | null;
  /** `loadWorkspace` 是否真的返回了工作区（`null` = 失败或被取消）。 */
  loaded: boolean;
  /** 这次加载是否被取消（代次已推进 / 恢复被接管）。 */
  cancelled: boolean;
}

/**
 * 五条业务链的"什么时候失效 / 什么时候核验"策略。
 *
 * 为什么单独抽出来：这些判断如果写在 `DocumentActionsContext.tsx` 里，就无法被
 * `node:test` 驱动（`.tsx` 不能被 import），只能靠源码字符串断言——
 * 而"添加失败后不该核验""移除结果未知时不该核验""两项成员操作重叠时谁核验"
 * 恰恰是最需要被真实演一遍的性质。**规则只有这一份实现，Provider 只做转发。**
 *
 * 归属纪律（DR02）：所有 `begin*` 都把票据**交还给调用方**，`after*` 必须收下
 * 同一张票据。桥接层不再持有任何"当前票据"槽位——旧操作永远拿不到新操作的票据。
 */
export interface WorkspaceVerificationBridge {
  /** 添加：真实 pick 请求之前领票（调用方自己拿着）。 */
  beginAdd(): BusinessTicket;
  /** 添加：收敛后（含异常、取消、零变更）凭自己的票据结算。 */
  afterAdd(ticket: BusinessTicket | undefined, report: AddMutationReport): Promise<VerificationReport>;

  /** 只读重新同步：开始实际读取之前领票。 */
  beginResync(): BusinessTicket;
  afterResync(
    ticket: BusinessTicket | undefined,
    report: ResyncMutationReport,
  ): Promise<VerificationReport>;

  /** 移除：真实 remove 请求之前领票（本地阻断 / Demo 等零提交路径不会走到这里）。 */
  beginRemove(projectId: string): BusinessTicket;
  afterRemove(
    ticket: BusinessTicket | undefined,
    report: RemoveMutationReport,
  ): Promise<VerificationReport>;

  /** 连接开始：**代次必须先推进**，否则票据一到手就过期。 */
  beginConnect(): BusinessTicket;
  /** 连接收敛：只有"确实连上且是 Multi"才核验；自身的 Demo→Live 不算过期。 */
  settleConnect(
    ticket: BusinessTicket,
    connected: ConnectResult | null,
    options?: ConnectSettleOptions,
  ): Promise<VerificationReport>;

  /** 模式切换：租约到手时领票（同步作废旧证据，不等最终提交）。 */
  beginModeSwitch(): BusinessTicket;
  /** 模式切换终态：blocked 什么都不做；demo 只标注理由；live 按**真实加载结果**决定。 */
  afterModeSwitch(
    ticket: BusinessTicket | null,
    mode: ClientMode,
    status: 'switched' | 'aborted' | 'blocked',
    load: ModeSwitchLoad,
  ): Promise<VerificationReport | null>;

  /** 项目重命名成功：Host 结构修订号已经变了，旧证据的 revision 不再是最新。 */
  afterRename(): Promise<VerificationReport>;

  /** 身份同步窗口开合之后的同步复核（`gate.holdIdentity()` / 待同步落定）。 */
  reconcileIdentity(): void;

  /** 归属事件落地之后的同步复核（成员集合 / 摘要 / 模式 / 代次真变了就作废）。 */
  reconcile(): void;

  /** 唯一可信集合出口（转调状态机）。 */
  verifiedForWrite(): VerifiedProjects | null;
  /** 显式失效（工作区切换 / 重连 / 身份待同步等外部事件）。 */
  invalidate(reason: VerifiedUnknownReason): void;
  /** 诊断。 */
  state(): VerifiedState;
  pendingOperations(): number;
  tainted(): boolean;
  /** Provider 卸载 / 实例替换：旧异步结果不得再产生证据或排程。 */
  dispose(): void;
  /** Provider（重新）挂载：恢复活性（StrictMode 的模拟卸载之后会用到）。 */
  attach(): void;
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

/**
 * 添加的 Host 侧结果是否**没有收敛**（§6.1）。
 *
 * "没有收敛" ≠ "失败"：失败（bootstrap 连不上、明确被拒）意味着 Host 一个字节都没改；
 * 而结果未知 / 已登记但同步没走完，意味着 Host 侧**可能**已经改了，只是我们没看见。
 */
export function addOutcomeUnconverged(report: AddMutationReport): boolean {
  const result = report.result;
  if (result === null) return true; // 编排层抛异常：Host 是否登记未知
  if (result.kind === 'unknown') return true;
  if (result.kind === 'registered-unsynced') return true;
  if (result.kind === 'applied') {
    // Host 明明说登记了，但三个同步副作用有一个没走完 → 结构变了而我们没看全
    return !(report.projectsSynced && report.rootSynced && report.identitySynced);
  }
  return false;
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

/** 移除的 Host 侧结果是否**没有收敛**（§6.1）。 */
export function removeOutcomeUnconverged(report: RemoveMutationReport): boolean {
  const result = report.result;
  if (result === null) return true;
  if (result.kind === 'unknown') return true;
  // Host 说撤销了，但新摘要没落定：结构变了而我们没看全
  if (result.kind === 'removed') return !report.identitySynced;
  return false;
}

const NO_TICKET = (): Promise<VerificationReport> => Promise.resolve(SKIP('no-operation'));

export function createWorkspaceVerificationBridge(
  coordinator: VerifiedProjectsCoordinator,
): WorkspaceVerificationBridge {
  return {
    beginAdd() {
      const ticket = coordinator.beginOperation('add');
      // 成员集合从这一刻起可能已经不再可信（真实 pick 请求就在后面）
      coordinator.invalidate('mutating');
      return ticket;
    },

    afterAdd(ticket, report) {
      if (ticket === undefined) return NO_TICKET();
      return coordinator.settleOperation(ticket, {
        verify: shouldVerifyAfterAdd(report),
        unconverged: addOutcomeUnconverged(report),
      });
    },

    beginResync() {
      const ticket = coordinator.beginOperation('resync');
      coordinator.invalidate('mutating');
      return ticket;
    },

    afterResync(ticket, report) {
      if (ticket === undefined) return NO_TICKET();
      return coordinator.settleOperation(ticket, {
        verify: shouldVerifyAfterResync(report),
        // 只读重读不会在 Host 侧留下未完成的事务，因此不会污染批次
        unconverged: false,
        /*
         * 只有**真的读到了 Host 项目列表**才算一次完整重读，才有资格清除
         * 更早批次留下的不确定性。读失败 / 抛异常的 resync 什么都没看见。
         */
        rebuild: report.projectsSynced,
      });
    },

    beginRemove() {
      const ticket = coordinator.beginOperation('remove');
      coordinator.invalidate('mutating');
      return ticket;
    },

    afterRemove(ticket, report) {
      if (ticket === undefined) return NO_TICKET();
      return coordinator.settleOperation(ticket, {
        verify: shouldVerifyAfterRemove(report),
        unconverged: removeOutcomeUnconverged(report),
      });
    },

    beginConnect() {
      return coordinator.beginOperation('connect');
    },

    settleConnect(ticket, connected, options) {
      if (connected === null) {
        // 没连上 / 被取消 / 列表读取失败：绝不能借一次旁路快照把证据"补"出来
        return coordinator.settleOperation(ticket, { verify: false });
      }
      return coordinator.settleOperation(ticket, {
        verify: connected.workspaceMode === 'multi',
        /*
         * 连接**自身**合法地把模式推进到 live。这不是"外部切模式"：
         * 外部切模式 / 重连都会推进加载代次，`ticketCurrent()` 照样判过期。
         */
        terminal: { mode: 'live' },
        // 连接必然重新读了完整工作区：可以清除更早的未知结果污染
        rebuild: true,
        cancelled: options?.cancelled,
      });
    },

    beginModeSwitch() {
      // 租约到手：旧证据立刻作废（不等最终提交），再领这次切换**自己的**票据
      coordinator.invalidate('stale');
      return coordinator.beginOperation('switch-mode');
    },

    afterModeSwitch(ticket, mode, status, load) {
      // 租约都没建立（前置检查挡住）：不失效、不发请求、不结算任何东西
      if (status === 'blocked' || ticket === null) return Promise.resolve(null);

      if (status === 'switched' && mode === 'demo') {
        // Demo 没有 Host：只标注理由，绝不发快照请求
        coordinator.invalidate('demo');
        void coordinator.settleOperation(ticket, {
          verify: false,
          terminal: { mode: 'demo', ...(load.epoch !== null ? { epoch: load.epoch } : {}) },
        });
        return Promise.resolve(null);
      }

      if (status === 'switched') {
        /*
         * §7.2：**必须**真实读取 loadWorkspace 的返回值。
         * `switched` 只说明 Host View 都归还成功了；加载失败 / 被取消时，
         * 界面上的成员集合并没有换到新工作区，此刻建立证据就是在给旧结构盖章。
         */
        if (!load.committed || !load.loaded || load.cancelled || load.epoch === null) {
          void coordinator.settleOperation(ticket, {
            verify: false,
            terminal: { mode: 'live', ...(load.epoch !== null ? { epoch: load.epoch } : {}) },
            // Host 已经切到 live 了，但我们没看见新结构：本代次不能建立证据
            unconverged: true,
          });
          return Promise.resolve(
            SKIP(load.cancelled ? 'not-current' : 'not-requested'),
          );
        }
        return coordinator.settleOperation(ticket, {
          verify: true,
          terminal: { mode: 'live', epoch: load.epoch },
          rebuild: true,
        });
      }

      /*
       * 中止（§7.3）：旧证据在租约阶段就作废了，不能"恢复"回来。
       * 只有本次事务仍归属当前工作区、且没有未收敛条件时，才允许一次**新**核验。
       * 终态归属就是发起归属：中止不会推进代次，也不会提交模式。
       */
      return coordinator.settleOperation(ticket, { verify: true });
    },

    afterRename() {
      /*
       * 项目重命名的真实 Host 契约：`ProjectRuntime.renameProject` 每次都会
       * `revision += 1`（`project-runtime.ts:1067`）。旧证据带着旧的 revision，
       * 已经不再是"当前结构"的证据 —— 不能因为 `workspaceKey` 没变就把它留着。
       *
       * 失效之后立刻做一次**新**核验：否则重命名会让标记写入永久停在 unknown
       * （保守保护不能演变成永久无法恢复）。
       */
      coordinator.invalidate('stale');
      return coordinator.verifyNow();
    },

    reconcileIdentity() {
      // 状态机会按实时 `identityPending` 复核并当场作废；这里只是把时机提前
      void coordinator.verifiedForWrite();
    },

    reconcile() {
      // 同上：成员集合 / 摘要 / 代次 / 模式任一项真变了就当场作废，没变就保持原样
      void coordinator.verifiedForWrite();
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

    tainted() {
      return coordinator.tainted();
    },

    dispose() {
      coordinator.dispose();
    },

    attach() {
      coordinator.attach();
    },
  };
}
