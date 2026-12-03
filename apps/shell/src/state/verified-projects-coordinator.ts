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
 * ## R2 修掉的六个真实缺陷（对应复审 F01–F06）
 *
 * 1. **同步权威状态没有被观察**：R1 用 `useEffect` + `projectIdsSignature` 观察状态，
 *    而 React 批处理会把 `A→B→A` 折叠成一次渲染 —— 中间那一拍从未被看到，ABA 因此
 *    完全不可见。现在归属复核挂在 `SyncStore` 的**同步提交**上（`reconcileCommit`）。
 * 2. **失效只覆盖"已登记证据"**：`verifiedForWrite()` 在 `loading`（有在途核验）时
 *    直接返回 null，**不动**在途票据 —— 于是归属变了之后，那份旧快照仍然能登记成功。
 *    现在真实归属变化会走 `machine.invalidate()`：证据与在途票据一起作废。
 * 3. **模式切换的归属是"事后重新捕获"**：终态 epoch 在 `await` 之后读 `current()`，
 *    外部推进的代次会被当成自己的；Demo 分支还在判归属**之前**就 `invalidate`。
 *    现在终态归属必须在**任何状态写入之前**判定，且代次最多合法推进一代。
 * 4. **生命周期没有代数**：`dispose()` 清了在途集合却留着票据记录，`attach()` 之后
 *    旧票据又能结算、旧快照又能登记。现在按**生命周期代数**作废，且代数是不可逆的。
 * 5. **污染清除条件过宽**：`rebuild: report.projectsSynced` 让"列表读到、根层失败"
 *    也算完整重读；清除还发生在取消检查之前。现在要求完整成功事实、身份不 pending、
 *    未被取消，并且清除是**最后一步**。
 * 6. **重命名只看 APPLIED**：旧工作区的迟到 APPLIED 会作废当前新证据。现在必须同时
 *    满足"真的发过请求"与"发起归属仍是当前归属"。
 *
 * ## R3 修掉的四个边界（对应复审 R3-01–R3-04）
 *
 * 1. **相邻代次被当成合法阶段归属**：`inScope` 曾经用 `now === record.epoch + 1` 推断
 *    "这一代还是我的"，`ticketCurrent` 也用同一上界放行 `terminal.epoch`。于是旧事务在 E、
 *    一条新连接把代次推到 E+1 时，旧事务既被算成"当前在途"（挡住新连接），又能凭
 *    `terminal.epoch = E + 1` 取得核验资格。现在每个票据有一份**私有阶段集合**
 *    （`record.stages`）：出生时只有发起代次，模式切换在 `loadEpoch.start()` 之后用
 *    `claimStage()` 把那一代登记进来，**只有登记过的代次才算它的归属**。
 * 2. **代次推进隐式解除未知结果保护**：曾经 `taintApplies = tainted && taintEpoch === epoch`，
 *    于是模式租约（`loadEpoch.cancel()` 会推进）、连接失败、加载失败、被取消的重读
 *    都会"顺手"解除保护——它们一个字节都没读到。现在污染不按代次过滤，
 *    只有一次完整、合法、未取消的重读能在最后一步清除它。
 * 3. **旁路回调没有生命周期资格**：重命名的 APPLIED 在 `dispose → attach` 之后仍能作废
 *    新证据、开新快照；旧连接的回调仍会放开身份门禁并替新实例排程。现在发起凭据由
 *    `captureOwnership()` 带上**生命周期代数**，连接入口用 `lifecycleToken()` /
 *    `ownsLifecycle()` 复核。
 * 4. **同步订阅允许重入**：观察者在通知期间再次 `dispatch` 会让参数里的 `current` 与
 *    `getState()` 分叉（细节在 `sync-store.ts`）。现在重入在 reducer 执行之前被拒绝，
 *    属于 SyncStore 自己的契约，编排器这边只需要保证"观察者不 dispatch"。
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
 * - **代次隔离**：在途集合只统计"自己的阶段集合包含当前代次"的票据（普通业务只有发起
 *   代次；模式切换是发起代次 + 它**真的登记过**的那一代）。旧代次的完成既不阻塞当前代次，
 *   也不改动当前代次的活动集合（不变量 1、2）。
 * - **最后收敛者核验**：某个操作收敛时，如果同代次还有别的操作在途，它不核验；
 *   最后一个收敛的操作核验（不变量 3、4）。**与完成顺序无关**：无论 A 先结束
 *   还是 B 先结束，都是"最后那个"拿到核验资格（不变量 5）。
 * - **未知结果污染**（R3-02 起**不按代次失效**）：有操作以"Host 侧结果未知 / 同步不完整"
 *   收敛时，整批标记为 `unconverged`，此后任何核验都被拒绝——不能因为同批次另一个操作
 *   正常收敛，也不能因为"代次推进了一代"，就推断 Host 侧已经没有未完成的事务（§6.1）。
 *   清除只允许**新发起的完整重读**（connect / resync），并且它必须在污染记录之后开始
 *   （`taintAt === taintSerial`），否则"在旧操作尚未收敛时就开始的 resync"会被误当成
 *   消除不确定性的证据。清除是 `settleOperation` 的**最后一步**：归属、在途、取消、
 *   身份窗口全部通过之后才执行。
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

/* ------------------------------------------------------------------ *
 * 0. 权威状态的归属签名（F01 / F02）
 * ------------------------------------------------------------------ */

/**
 * 权威状态里**会改变证据归属**的四个维度。
 *
 * 刻意只有这四个：
 * - 项目**顺序**、显示名称、`READY ↔ UNAVAILABLE`、当前活动项目、标签 / 布局
 *   都不是成员集合变化，不该让证据失效（否则"保守"会变成"标记永远不写"）；
 * - 身份窗口（`gate.identityPending`）与两个计数器（`loadEpoch` / `identityRevision`）
 *   不是 `WorkspaceState` 的字段，由调用点在**各自的真实事件**上单独作废（见 §F02）。
 */
export interface OwnershipSignature {
  mode: 'live' | 'demo';
  workspaceMode: WorkspaceMode;
  workspaceKey: string | null;
  /** 成员 id（顺序无关；比较时按严格集合）。 */
  projectIds: readonly string[];
}

/** 与 `verified-projects.ts` 同一份 id 规则（那边冻结，不能 import 私有常量）。 */
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * 严格成员集合相等：非法 / 重复输入一律判**不等**（保守）。
 *
 * 重复成员本身不该出现在 reducer 里；真出现了说明上游出了问题。这时"看起来一样"
 * 比"保守作废"危险得多——所以不复用宽松比较，也不做去重修补。
 */
function sameMemberIds(left: readonly string[], right: readonly string[]): boolean {
  if (!left.every((id) => PROJECT_ID_RE.test(id))) return false;
  if (!right.every((id) => PROJECT_ID_RE.test(id))) return false;
  if (left.length !== right.length) return false;
  if (new Set(left).size !== left.length) return false;
  if (new Set(right).size !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((id) => rightSet.has(id));
}

/**
 * 两次权威提交之间，归属是不是真的变了？变了就给一个**结构化理由**（直接喂给状态机）。
 *
 * 为什么返回值是 `VerifiedUnknownReason` 而不是布尔：失效理由要能被诊断与断言，
 * 文案匹配在这条链上从来不算证据。
 */
export function ownershipChangeReason(
  previous: OwnershipSignature,
  current: OwnershipSignature,
): VerifiedUnknownReason | null {
  if (current.mode !== previous.mode) return current.mode === 'demo' ? 'demo' : 'stale';
  if (current.workspaceMode !== previous.workspaceMode) {
    return current.workspaceMode === 'legacy' ? 'legacy' : 'workspace-changed';
  }
  if (current.workspaceKey !== previous.workspaceKey) return 'workspace-changed';
  if (!sameMemberIds(previous.projectIds, current.projectIds)) return 'membership-mismatch';
  return null;
}

/** 比较"发起归属"用的窄形状（重命名这类无票据操作）。 */
export interface OwnershipOrigin {
  mode: 'live' | 'demo';
  workspaceKey: string | null;
  epoch: number;
  /**
   * 签发时的生命周期代数（`coordinator.captureOwnership()` 注入）。
   *
   * 省略表示"调用方声明它属于当前生命周期"——只有测试与内部路径会省略；
   * 生产 Provider 一律用 `captureOwnership()`，因此 `dispose → attach` 之后
   * 上一生命周期的 APPLIED 一定被拒（R3-03 / 基线探针 P5）。
   */
  lifecycle?: number;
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
  /**
   * **本次操作真实拥有**的代次集合（R3-01）。
   *
   * 出生时只有发起代次。模式切换在 `commit()` 里真的 `loadEpoch.start()` 之后，
   * 通过 `claimStage()` 把那一代登记进来——**只有登记过的代次才算它的归属**。
   *
   * 为什么不能用"数值相邻"推断：旧事务在 E、一条新连接把代次推到 E+1 时，
   * `E + 1` 恰好相邻，于是旧事务既被算成"当前在途"（挡住新连接），
   * 又能凭 `terminal.epoch = E + 1` 取得核验资格——它从未参与过那一代。
   */
  readonly stages: Set<number>;
  /** 发起时的污染序号：判定"这次操作是不是污染之后新发起的完整重读"。 */
  readonly taintAt: number;
  /** 签发时的生命周期代数（`dispose()` 会让代数 +1，旧记录从此永久沉默）。 */
  readonly lifecycle: number;
  /** 签发时实例已经销毁：这张票据从出生起就没有资格（F04）。 */
  readonly dead: boolean;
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
  /**
   * 本次操作**真实登记过**的代次（见 `claimStage`）。
   *
   * 不是"可以随便声明的更大数字"：`terminal.epoch` 必须落在本次操作登记过的阶段集合里，
   * 否则结算直接判 `not-current`（R3-01 / 基线探针 P2）。
   */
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
  /**
   * 这次操作**完整地**重新读取了 Host 状态：合法地清除未知结果污染。
   *
   * 成立条件（F05，缺一不可）：本次读的**内容**完整（列表 + 根层 + 摘要）、
   * 发起归属仍在、没有同代次在途、未被取消、身份不在待同步、
   * 并且污染记录早于本次发起（`taintAt === taintSerial`）。
   * 前四条由调用方声明 + `settleOperation` 逐项复核，最后一条由序号比对。
   */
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
  /**
   * **本次操作真实领取了一个新代次**（R3-01）：只有模式切换在 `loadEpoch.start()` 之后
   * 立刻调用它，把那一代登记成自己的合法阶段。
   *
   * 规则（缺一不可）：只有 `switch-mode` 可以登记；只能登记 `发起代次 + 1`
   * （一次切换最多推进一代）；重复登记同一代是无害的幂等操作。
   * 返回 `false` = 这次登记不被承认，调用方不得据此声明终态归属。
   */
  claimStage(ticket: BusinessTicket, epoch: number): boolean;
  /** 业务操作收敛（成功 / 失败 / 取消 / 结果未知都要调用，且必须带自己的票据）。 */
  settleOperation(ticket: BusinessTicket, options?: SettleOperationOptions): Promise<VerificationReport>;
  /** 立即核验一次（重命名之后用）。与其它入口共用同一套资格判定。 */
  verifyNow(): Promise<VerificationReport>;
  /**
   * 权威状态**同步提交**之后：归属维度真的变了就**当场作废**。
   *
   * 与 `verifiedForWrite()` 的关键区别：这里走 `machine.invalidate()`，它同时清掉
   * 已登记证据**与在途核验票据**。`verifiedForWrite()` 在 `loading` 时只返回 null，
   * 那份旧快照仍然能在下一秒登记成功——那正是 F02 要消灭的窗口。
   */
  reconcileCommit(previous: OwnershipSignature, current: OwnershipSignature): void;
  /**
   * 身份窗口开合点（`holdIdentity()` / 待同步落定）：pending 为真就**作废**（含在途票据）。
   *
   * 为什么不能只 `verifiedForWrite()`：`pending: true → false` 之后
   * `identityPending` 回到 false，若只看"已登记证据"，一份在 pending 窗口里发出的
   * 核验会带着"身份曾经不可信"的结论被登记成证据。
   */
  reconcileIdentity(): void;
  /**
   * 只读：某个**尚未结算**的结果是否仍归属当前工作区（**不改任何状态**）。
   *
   * 模式切换的终态必须先用它确认归属，再做任何 `invalidate` / 结算：否则一个迟到的
   * 旧事务会作废新工作区刚建立的证据。
   */
  owns(ticket: BusinessTicket, terminal?: OperationTerminal): boolean;
  /** 只读：给定的发起归属是否仍是当前归属（重命名这类无票据操作用）。 */
  ownsOwnership(origin: OwnershipOrigin): boolean;
  /**
   * 取一份**带生命周期代数**的归还凭据（R3-03）。
   *
   * 重命名 / 连接这类"发出请求时已经离开编排器、回来时才结算"的旁路回调，
   * 必须在**请求发出那一刻**取一份凭据；`dispose()` 之后这份凭据永久失效，
   * 哪怕实例已经被 `attach()` 重新激活。
   */
  captureOwnership(): OwnershipOrigin;
  /** 当前生命周期代数（只在"发出 → 回来"之间比较相等性，不参与任何业务判定）。 */
  lifecycleToken(): number;
  /** 给定代数是否仍是当前生命周期（旧生命周期的旁路回调一律不排程、不放开身份门禁）。 */
  ownsLifecycle(token: number): boolean;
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
  let disposed = false;
  /**
   * **生命周期代数**（F04）。
   *
   * `dispose()` 会让它 +1，**永不回退**：`attach()` 只恢复"能不能继续干活"，不会让
   * 上一代发出的票据重新有效。票据记录里存着签发时的代数，结算时逐一代数比对——
   * 因此"先 dispose、再 attach、然后旧票据回来"这条路径上，旧票据永久沉默。
   */
  let lifecycle = 0;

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
   * 某个在途票据**是否仍属当前代次的活动集合**（F03 §6.3 / R3-01）。
   *
   * - 普通业务操作：发起代次 == 当前代次才算在途。旧代次的完成既不该阻塞当前代次，
   *   也不该被当前代次的判定看到。
   * - 模式切换：只看**它自己真实登记过的阶段**（`record.stages`）。出生时只有发起代次；
   *   只有 `commit()` 里真的 `loadEpoch.start()` 之后调用过 `claimStage()`，新代次才算它的。
   *
   *   R2 的写法是"`now === record.epoch || now === record.epoch + 1`"，那是**数值相邻**
   *   推断归属：旧事务在 E、一条新连接把代次推到 E+1 时，旧事务会被当成"当前在途"，
   *   把新连接永久挡成 `operation-pending`（基线探针 P1）。
   */
  const inScope = (record: TicketRecord, now: number): boolean => {
    if (record.kind === 'switch-mode') return record.stages.has(now);
    return record.epoch === now;
  };

  /**
   * 同代次在途操作数。
   *
   * 用 `inScope` 而不是"所有 switch-mode 都算"：R1 的写法让一个永远不结算的旧模式事务
   * 把新工作区永久挡在 `operation-pending`（F03 §6.3 / 基线探针 P6）。
   */
  const pendingInScope = (): number => {
    const now = epochNow();
    let count = 0;
    for (const ticket of active) {
      const record = records.get(ticket);
      if (record === undefined) continue;
      if (inScope(record, now)) count += 1;
    }
    return count;
  };

  /**
   * 未知结果保护是否生效（R3-02）。
   *
   * 刻意**不**再按代次过滤：代次推进本身**不是**"Host 侧的未知操作已经收敛"的证据。
   * 现实里推进代次的路径有一半什么都没读到——模式租约（`loadEpoch.cancel()` 会推进）、
   * 连接失败、新模式的加载失败、被取消的重读。把它们当成"新工作区，污染自然失效"，
   * 就等于用一个没看见任何东西的动作解除了不确定性保护（基线探针 P3 / P4）。
   *
   * 清除只有一条路：`settleOperation({ rebuild: true })` 且完整成功事实、归属、在途、
   * 取消、身份窗口、污染序号全部通过（见下面的"最后一步"）。
   */
  const taintApplies = (): boolean => tainted;

  /**
   * 票据是否仍归属当前工作区。
   *
   * 只比 mode + epoch（合法操作自己会改摘要，`identityRevision` 不参与）。
   * 终态归属由本次操作自己声明，但**受两道约束**：
   * 1. 只有连接与模式切换可以改模式；
   * 2. 声明的代次必须落在 `record.stages` 里 —— 也就是**真的登记过**的那几代。
   *    没有这条，一个旧事务只要把 `terminal.epoch` 写成"当前代次"就能取得资格
   *    （R3-01 / 基线探针 P2）。
   */
  const ticketCurrent = (
    ticket: BusinessTicket,
    record: TicketRecord,
    terminal: OperationTerminal | undefined,
  ): boolean => {
    const wantMode = terminal?.mode ?? ticket.mode;
    if (wantMode !== record.mode && !MODE_TRANSITION_KINDS.has(record.kind)) return false;
    const wantEpoch = terminal?.epoch ?? ticket.epoch;
    if (!record.stages.has(wantEpoch)) return false;
    const now = host.ownership();
    return now.mode === wantMode && now.epoch === wantEpoch;
  };

  const reportOf = (
    settleOutcome: ReturnType<VerifiedProjectsMachine['settleVerification']>,
    runLifecycle: number,
  ): VerificationReport => {
    if (settleOutcome.status === 'ignored') return SKIP('replaced');
    const state = settleOutcome.state;
    if (state.kind === 'verified') {
      /*
       * 只有**真的**登记成功才重新排程：登记成功意味着 `verifiedForWrite()` 现在
       * 能导出集合，下一次自动保存就会把标记写下去。被忽略 / unknown 都不排程——
       * 那会让"这次没有证据"变成一次无意义的写入尝试。
       *
       * 同时要求**生命周期代数没变**：一次跨 dispose / attach 的迟到响应即使看起来
       * 成功，也不得替一个已经死掉的自动保存实例排程（F04）。
       *
       * 这里**只**排程标记通道的"因为有了新证据"那一次；布局保存的排程由
       * `createWorkspaceKeyApplier` 与连接入口独立完成，与本函数无关（§9.3 / §10）。
       */
      if (!disposed && lifecycle === runLifecycle) host.schedule();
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
   *
   * 生命周期代数在**发起时**记下，每次 await 之后比对：`attach()` 之后
   * `disposed` 又变回 false，只看这个布尔会让上一代的响应重新登记证据（F04）。
   */
  const runVerification = async (): Promise<VerificationReport> => {
    const runLifecycle = lifecycle;
    const ticket = host.machine.beginVerification();
    let outcome: WorkspaceSnapshotOutcome;
    try {
      outcome = await host.snapshot();
    } catch (error) {
      if (disposed || lifecycle !== runLifecycle) return SKIP('disposed');
      return reportOf(host.machine.rejectVerification(ticket, error), runLifecycle);
    }
    /*
     * 实例已经销毁 / 已经换代（Provider 卸载后重新挂载）：这次响应属于一个已经不存在
     * 的工作区视图，一个字段都不能登记。
     */
    if (disposed || lifecycle !== runLifecycle) return SKIP('disposed');
    return reportOf(host.machine.settleVerification(ticket, outcome), runLifecycle);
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
    /*
     * 只记账，**不**按代次重置（R3-02）：代次推进不是"未知操作已收敛"的证据。
     * 清除只发生在 `settleOperation` 的最后一步（完整重读 + 全部资格检查通过）。
     */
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
        // 出生时只拥有发起代次；模式切换在 commit 之后由 claimStage 登记下一代的归属
        stages: new Set([now.epoch]),
        taintAt: taintSerial,
        lifecycle,
        dead: disposed,
        settled: false,
      });
      /*
       * 已经销毁的实例不再接收新的有效业务操作（F04）：票据照样返回（调用方的
       * `finally` 才有东西可交），但它不进入活动集合，结算时会直接判 `disposed`。
       */
      if (!disposed) active.add(ticket);
      return ticket;
    },

    claimStage(ticket, epoch) {
      const record = records.get(ticket);
      if (record === undefined) return false;
      // 已结算 / 已销毁 / 上一生命周期：登记不会让一张死票据复活
      if (record.settled || record.dead || disposed) return false;
      if (record.lifecycle !== lifecycle) return false;
      // 只有模式切换会合法推进代次；而且一次切换最多推进一代
      if (record.kind !== 'switch-mode') return false;
      if (epoch !== record.epoch + 1) return false;
      /*
       * "真的领取了"必须与**当前代次**一致：`commit()` 里 `loadEpoch.start()` 之后
       * 当前代次就是这一代。若此刻还停在发起代次，说明这一代不是它推进的
       * （而是别人推进的），登记它就是凭"数值相邻"偷归属。
       */
      if (epochNow() !== epoch) return false;
      record.stages.add(epoch);
      return true;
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
      // 上一生命周期签发的票据永久沉默（dispose 已经 +1，attach 不会回退）
      if (record.dead || record.lifecycle !== lifecycle) return SKIP('disposed');

      /*
       * 被取代 / 不属于当前工作区的完成结果必须**彻底沉默**：
       * 不 invalidate、不排程、不改任何状态，也不能污染当前代次的批次。
       */
      if (!ticketCurrent(ticket, record, options?.terminal)) return SKIP('not-current');

      if (options?.unconverged) recordTaint();

      if (options?.verify === false) {
        return SKIP(options?.unconverged ? 'unconverged' : 'not-requested');
      }
      if (pendingInScope() > 0) return SKIP('operation-pending');
      // 最后一道外部取消判定：只有在这之后才真的发请求
      if (options?.cancelled?.()) return SKIP('not-current');

      /*
       * 污染清除是**最后一步**（F05）：归属、在途、取消三道检查都通过之后才允许。
       * 放在取消检查之前，等于"一次被取消的读取也能解除不确定性保护"（基线探针 P9）。
       *
       * `record.taintAt === taintSerial` 表达"本次重读之后没有产生更新的不确定性"：
       * 期间只要又记录过一次污染，序号就会变，这次重读只能算开始得太早。
       * 身份待同步时不成立——那时读到的身份本身还没有定论。
       */
      const now = host.ownership();
      if (
        options?.rebuild &&
        !now.identityPending &&
        tainted &&
        record.taintAt === taintSerial
      ) {
        tainted = false;
      }
      return verifyIfAllowed();
    },

    async verifyNow() {
      return verifyIfAllowed();
    },

    reconcileCommit(previous, current) {
      if (disposed) return;
      const reason = ownershipChangeReason(previous, current);
      if (reason !== null) {
        /*
         * 走 `machine.invalidate()` 而不是 `verifiedForWrite()`：前者**同时**摘掉在途
         * 核验票据。只清"已登记证据"会让 loading 中那份旧快照随后登记成功（F02）。
         */
        host.machine.invalidate(reason);
        return;
      }
      /*
       * 归属没变：仍按实时归属复核已登记证据（`loadEpoch` / `identityRevision` 的漂移
       * 不在 `WorkspaceState` 里，只能靠这条惰性复核兜住）。此处**不**动在途票据——
       * 归属没变时那份请求本来就是合法的。
       */
      void host.machine.verifiedForWrite();
    },

    reconcileIdentity() {
      if (disposed) return;
      if (host.ownership().identityPending) {
        host.machine.invalidate('identity-pending');
        return;
      }
      void host.machine.verifiedForWrite();
    },

    owns(ticket, terminal) {
      if (disposed) return false;
      const record = records.get(ticket);
      if (record === undefined || record.settled || record.dead) return false;
      if (record.lifecycle !== lifecycle) return false;
      return ticketCurrent(ticket, record, terminal);
    },

    ownsOwnership(origin) {
      if (disposed) return false;
      /*
       * 生命周期先判（R3-03）：`dispose → attach` 之后 `disposed` 又变回 false，
       * 但代数已经 +1。上一生命周期取到的凭据必须**永久**失效，否则一次迟到的
       * APPLIED 会作废新实例刚建立的证据、还会替它开一次快照（基线探针 P5）。
       * 省略 `lifecycle` = 调用方声明"属于当前生命周期"（仅测试 / 内部路径）。
       */
      if (origin.lifecycle !== undefined && origin.lifecycle !== lifecycle) return false;
      const now = host.ownership();
      return (
        now.mode === origin.mode &&
        now.workspaceKey === origin.workspaceKey &&
        now.epoch === origin.epoch
      );
    },

    captureOwnership() {
      const now = host.ownership();
      return {
        mode: now.mode,
        workspaceKey: now.workspaceKey,
        epoch: now.epoch,
        lifecycle,
      };
    },

    lifecycleToken() {
      return lifecycle;
    },

    ownsLifecycle(token) {
      return !disposed && token === lifecycle;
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
      /*
       * 代数 +1：上一生命周期签发的票据从此**永久**没有结算资格（F04）。
       * 不能只清 `active`：票据记录还在 WeakMap 里，`attach()` 之后
       * `disposed === false`，旧票据就会重新"有资格"（基线探针 P3）。
       */
      lifecycle += 1;
      active.clear();
      /*
       * 摘掉在途核验票据并清掉证据：否则一个已经在路上的快照响应回来时，
       * 仍然会被登记成"可信成员集合"——那份证据属于一个已经消失的界面。
       */
      host.machine.invalidate('stale');
    },

    attach() {
      /*
       * 只恢复"能不能继续干活"。**不**回退 `lifecycle`，也不恢复任何旧票据：
       * React StrictMode 的"挂载 → 卸载 → 挂载"之后，旧异步结果一个都不认（F04）。
       */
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
  /**
   * 模式切换：`commit()` 里真的 `loadEpoch.start()` 之后，**立刻**把这一代登记成本次
   * 事务的合法阶段（R3-01）。
   *
   * 不登记 = 这一代不属于它：`afterModeSwitch` 会按 `not-current` 处理（零请求、
   * 不污染、不改证据），而 `pendingInScope` 也不会把它算成"当前在途"。
   */
  claimModeStage(ticket: BusinessTicket | null, epoch: number): boolean;
  /**
   * 模式切换终态：**先判归属，再改状态**。
   *
   * - `blocked`：租约都没建立，什么都不做（零失效、零请求）；
   * - `failed`：事务抛异常 —— 只释放票据，不核验（异常终态下证明不了成员集合是新的）；
   * - `switched` + `demo`：只标注理由，绝不发快照；
   * - `switched` + `live`：按**真实加载结果**决定；
   * - `aborted`：一次**新**核验恢复活性（归属仍是发起时的）。
   *
   * 任何一个终态在动手之前都必须先确认"这次事务仍归属当前工作区"：迟到的旧事务
   * 不能作废新工作区刚建立的证据，也不能改写当前可信状态。
   */
  afterModeSwitch(
    ticket: BusinessTicket | null,
    mode: ClientMode,
    status: 'switched' | 'aborted' | 'blocked' | 'failed',
    load: ModeSwitchLoad,
  ): Promise<VerificationReport | null>;

  /**
   * 项目重命名成功：Host 结构修订号已经变了，旧证据的 revision 不再是最新。
   *
   * `origin` 是**请求发出那一刻**的归属（Provider 在真实 `send` 里捕获）。
   * 省略表示"调用方已经确认归属仍是当前"（内部 / 测试用）；生产调用必须传。
   */
  afterRename(origin?: OwnershipOrigin): Promise<VerificationReport>;

  /** 身份同步窗口开合之后的同步复核（`gate.holdIdentity()` / 待同步落定）。 */
  reconcileIdentity(): void;

  /**
   * 权威状态**同步提交**之后的复核（F01 / F02）。
   *
   * 归属维度真变了 → 作废（含在途票据）；没变 → 只惰性复核已登记证据。
   */
  reconcileCommit(previous: OwnershipSignature, current: OwnershipSignature): void;

  /** 归属事件落地之后的同步复核（成员集合 / 摘要 / 模式 / 代次真变了就作废）。 */
  reconcile(): void;

  /** 带生命周期代数的发起凭据（重命名 / 连接这类旁路回调用；R3-03）。 */
  captureOwnership(): OwnershipOrigin;
  /** 当前生命周期代数（连接入口在**发出请求之前**记下，回来时比对）。 */
  lifecycleToken(): number;
  /** 给定代数是否仍是当前生命周期（旧生命周期的回调不得排程、不得放开身份门禁）。 */
  ownsLifecycle(token: number): boolean;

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
      /*
       * 只有**一次完整的成功重读**才有资格清除更早批次留下的不确定性（F05）：
       * 列表读到 / 根层补齐 / 摘要落定三件事都真的成功。`ok:true` 只说明请求返回了，
       * "列表成功、根层失败"仍然意味着我们没看见新结构（基线探针 P7）。
       *
       * 取消、身份待同步、在途业务、更新的污染，由 `settleOperation` 在清除之前
       * 逐条再判一次——这里只表达"这次读的**内容**够不够完整"。
       */
      const complete = shouldVerifyAfterResync(report);
      return coordinator.settleOperation(ticket, {
        verify: complete,
        // 只读重读不会在 Host 侧留下未完成的事务，因此不会污染批次
        unconverged: false,
        rebuild: complete,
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
      const multi = connected.workspaceMode === 'multi';
      return coordinator.settleOperation(ticket, {
        verify: multi,
        /*
         * 连接**自身**合法地把模式推进到 live。这不是"外部切模式"：
         * 外部切模式 / 重连都会推进加载代次，`ticketCurrent()` 照样判过期。
         */
        terminal: { mode: 'live' },
        /*
         * 只有 Multi 连接真的重读了完整成员集合，才有资格清除未知污染；
         * Legacy 连接只读了身份，它对"有哪些项目"一无所知。
         */
        rebuild: multi,
        cancelled: options?.cancelled,
      });
    },

    beginModeSwitch() {
      // 租约到手：旧证据立刻作废（不等最终提交），再领这次切换**自己的**票据
      coordinator.invalidate('stale');
      return coordinator.beginOperation('switch-mode');
    },

    claimModeStage(ticket, epoch) {
      if (ticket === null) return false;
      return coordinator.claimStage(ticket, epoch);
    },

    afterModeSwitch(ticket, mode, status, load) {
      // 租约都没建立（前置检查挡住）：不失效、不发请求、不结算任何东西
      if (status === 'blocked' || ticket === null) return Promise.resolve(null);

      /*
       * 终态归属必须在**任何状态写入之前**确定（F03 §6.1 / §6.2）：
       * - `switched`：本次事务合法提交了。Demo 只推进过租约那一次代次；Live 在
       *   `commit()` 里还会 `start()` 一次 —— 代次由**发起侧在 await 之前**捕获，
       *   而不是加载回来之后再读一次"当前代次"（那样会把别人的登录当成自己的）。
       * - `aborted` / `failed`：没有提交，仍属发起归属。
       */
      const terminal: OperationTerminal =
        status === 'switched'
          ? { mode, ...(load.epoch !== null ? { epoch: load.epoch } : {}) }
          : {};

      /*
       * 迟到的旧事务必须**彻底沉默**：不能 `invalidate`（那会清掉新工作区刚建立的
       * 证据，基线探针 P4），也不能发请求。结算只是把它自己的票据摘掉。
       */
      if (!coordinator.owns(ticket, terminal)) {
        void coordinator.settleOperation(ticket, { verify: false, terminal });
        return Promise.resolve(SKIP('not-current'));
      }

      if (status === 'failed') {
        /*
         * 事务抛异常（例如 `commit()` 里的加载崩了）：只释放票据，**不**核验。
         * 异常终态下我们无法证明成员集合是新的；留下不结算的票据更糟——它会永久
         * 占着"在途"，之后所有核验都被判 `operation-pending`（F03 §6.4）。
         */
        void coordinator.settleOperation(ticket, { verify: false, terminal });
        return Promise.resolve(SKIP('not-requested'));
      }

      if (status === 'switched' && mode === 'demo') {
        // Demo 没有 Host：只标注理由，绝不发快照请求
        coordinator.invalidate('demo');
        void coordinator.settleOperation(ticket, { verify: false, terminal });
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
            terminal,
            // Host 已经切到 live 了，但我们没看见新结构：本代次不能建立证据
            unconverged: true,
          });
          return Promise.resolve(SKIP(load.cancelled ? 'not-current' : 'not-requested'));
        }
        return coordinator.settleOperation(ticket, {
          verify: true,
          terminal,
          /*
           * 模式加载是一次**完整的**工作区重读：可以清除更早的未知污染。
           * 身份待同步 / 在途业务 / 取消由 `settleOperation` 在清除之前再判。
           */
          rebuild: true,
        });
      }

      /*
       * 中止（§7.3）：旧证据在租约阶段就作废了，不能"恢复"回来。
       * 只有本次事务仍归属当前工作区、且没有未收敛条件时，才允许一次**新**核验。
       * 终态归属就是发起归属：中止不会推进代次，也不会提交模式。
       */
      return coordinator.settleOperation(ticket, { verify: true, terminal });
    },

    afterRename(origin) {
      /*
       * 归属先判（F06）：旧工作区的 APPLIED 迟到结果不得作废当前新证据。
       * `origin` 由 Provider 在**真实 send 的那一刻**捕获——不是这里重新读一次
       * "当前归属"（那样任何迟到结果都会显得"仍在当前世界"）。
       */
      if (origin !== undefined && !coordinator.ownsOwnership(origin)) {
        return Promise.resolve(SKIP('not-current'));
      }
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
      // pending 为真 → 作废（含在途票据）；否则只惰性复核已登记证据
      coordinator.reconcileIdentity();
    },

    reconcileCommit(previous, current) {
      // 归属维度真变了 → 当场作废（证据 + 在途票据）；没变 → 只惰性复核
      coordinator.reconcileCommit(previous, current);
    },

    reconcile() {
      // 同上：成员集合 / 摘要 / 代次 / 模式任一项真变了就当场作废，没变就保持原样
      void coordinator.verifiedForWrite();
    },

    captureOwnership() {
      return coordinator.captureOwnership();
    },

    lifecycleToken() {
      return coordinator.lifecycleToken();
    },

    ownsLifecycle(token) {
      return coordinator.ownsLifecycle(token);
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
