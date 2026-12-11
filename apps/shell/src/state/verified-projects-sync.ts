/**
 * DR01 · 可信成员集合的**生产接线**（TASK-3E-4-R2 / R3）
 *
 * 这个模块只做"必须由生产代码完成、又必须能被 `node:test` 真实驱动"的几件事：
 *
 * 1. **权威状态 → 归属签名 → 作废**（F01 / F02）
 *    `connectVerifiedProjectsSync` 把 `SyncStore` 的同步提交事件接到核验编排器上。
 *    React effect 观察不到被批处理折叠掉的中间提交，订阅点必须在提交点上。
 * 2. **模式切换的阶段记录**（F03 / R3-01）
 *    `openModeSwitchStage` 在 `loadEpoch.start()` 之后**立即**记录本次领取的代次，
 *    并通过 `claim` 把这一代**登记**成本次事务的合法阶段。加载回来之后再读一次
 *    `current()` 是错的；"完成时声明一个更大的 epoch"同样是错的（R3-01）。
 * 3. **连接成功后的独立布局排程**（F10 / R3-03）
 *    `scheduleAfterConnect` 先判生命周期资格（旧实例的回调不得放开身份门禁、不得排程），
 *    再要求"连接真的拿到了工作区"；它与成员证据毫无关系——快照失败、证据为 null
 *    都不影响这次合法的布局保存。
 * 4. **重命名的归属**（F06 / R3-03）
 *    `shouldInvalidateAfterRename` 同时要求 APPLIED、真的发过请求、归属仍是当前，
 *    而且生命周期代数没变（`dispose → attach` 之后旧 APPLIED 一律无效）。
 * 5. **启动恢复的可取消安排**（R3A）
 *    `scheduleBootRestore` 把启动推迟到微任务：StrictMode 的第一次模拟挂载还没真正
 *    开始恢复就能被 cleanup 取消；有效挂载启动的仍是同一份完整 `restorer.restore()`。
 *    它不提供"第二条连接"——那是让原恢复降级为 ui-only 的根因。
 *
 * 为什么单独成模块而不是塞进 `DocumentActionsContext.tsx`：`.tsx` 不能被 `node:test`
 * import（没有 JSX 变换），塞进去就只能靠源码字符串断言——而"批处理漏看一次提交"
 * "await 之后重新读代次"恰恰是最需要被真正演一遍的性质。规则只有这一份实现，
 * Provider 与测试调的是同一个函数。
 */
import type { RenameOutcome } from '../client/client-api.ts';
import type { WorkspaceAction, WorkspaceState } from './types.ts';
import type {
  OwnershipOrigin,
  OwnershipSignature,
  WorkspaceVerificationBridge,
} from './verified-projects-coordinator.ts';

/* ------------------------------------------------------------------ *
 * 1. 权威状态 → 归属签名（F01）
 * ------------------------------------------------------------------ */

/**
 * 从**一次真实提交**的状态里取出归属维度。
 *
 * 只有四个维度：模式 / 同步模式 / 摘要 / 成员 id 集合。
 * 顺序、显示名、`READY ↔ UNAVAILABLE`、当前活动项目、标签与布局都不在这里——
 * 它们不是成员集合变化，让它们作废证据等于把"保守"变成"标记永远不写"。
 */
export function ownershipSignatureOf(state: WorkspaceState): OwnershipSignature {
  return {
    mode: state.mode,
    workspaceMode: state.workspaceMode,
    workspaceKey: state.workspaceKey,
    projectIds: state.projects.map((project) => project.projectId),
  };
}

/** `SyncStore.subscribe` 的形状（不 import 具体实现，保持通用）。 */
export type CommitSubscription = (
  listener: (previous: WorkspaceState, current: WorkspaceState, action: WorkspaceAction) => void,
) => () => void;

/** 归属复核需要的那一个能力（窄端口，便于测试只注入它）。 */
export type OwnershipReconciler = Pick<WorkspaceVerificationBridge, 'reconcileCommit'>;

/**
 * 生产接线：**每一次真实 reducer 提交**都复核一次归属。
 *
 * 返回取消订阅函数（Provider 在 effect cleanup 里调用）。
 *
 * 为什么不能只比较"最终状态"：`A→B→A` 两次提交之间没有任何渲染，effect 只能看到
 * 首尾相同的状态，于是 ABA 完全不可见（基线探针 P1）。订阅点必须在提交点上。
 */
export function connectVerifiedProjectsSync(
  subscribe: CommitSubscription,
  bridge: OwnershipReconciler,
): () => void {
  return subscribe((previous, current) => {
    bridge.reconcileCommit(ownershipSignatureOf(previous), ownershipSignatureOf(current));
  });
}

/* ------------------------------------------------------------------ *
 * 2. 模式切换的阶段记录（F03）
 * ------------------------------------------------------------------ */

/** 代次端口（`createLoadEpoch()` 的形状，摘成窄接口便于测试）。 */
export interface LoadEpochPort {
  /** 推进一代并返回"本代是否已被取消"的判定函数。 */
  start(): () => boolean;
  /** 当前代次。 */
  current(): number;
}

/**
 * 本次模式切换的**真实阶段记录**。
 *
 * `epoch` 是 `start()` 之后立刻读到的值 —— **不是**加载回来之后再读一次。
 * 后者会在"加载期间外部又推进了一代"时把别人的代次当成自己的归属，
 * 从而让一个已经过期的事务取得核验资格（基线探针 P5）。
 *
 * `finish()` 用**本代令牌**判定取消，而不是比较"当前代次是否还是这个数"：
 * 令牌在 `start()` 时就绑定了那一代，语义与 `loadWorkspace` 的 `isCancelled` 一致。
 */
export interface ModeSwitchStage {
  readonly epoch: number;
  /** 本代是否已被取消（`loadWorkspace` 用它做每次 await 之后的自检）。 */
  readonly cancelled: () => boolean;
  /**
   * 这一代是否真的归属本次事务（R3-01）。
   *
   * `false` 只可能来自 `claim()` 拒绝（票据已结算 / 已销毁 / 不是模式切换 / 代数不相邻）。
   * 调用方仍然照常走 `finish()`，但 `afterModeSwitch` 会因为"没登记过"而判 `not-current`。
   */
  readonly owned: boolean;
  /** 加载结束后落定真实的加载结果（`loaded` 来自 `loadWorkspace` 的返回值）。 */
  finish(loaded: boolean): {
    committed: true;
    epoch: number;
    loaded: boolean;
    cancelled: boolean;
  };
}

export interface ModeSwitchStageHooks {
  /**
   * 把本次真实领取到的代次登记成本次事务的合法阶段。
   *
   * 生产实现就是 `bridge.claimModeStage(ticket, epoch)`；返回 `false` 表示这一代不属于
   * 本次事务（例如票据已经在别处结算）。**不能**用"完成时声明一个更大的 epoch"代替它：
   * 那就是 R3-01 要消灭的"数值相邻即归属"（基线探针 P2）。
   */
  claim?: (epoch: number) => boolean;
}

export function openModeSwitchStage(
  loadEpoch: LoadEpochPort,
  hooks: ModeSwitchStageHooks = {},
): ModeSwitchStage {
  const cancelled = loadEpoch.start();
  // 必须紧挨着 start()：任何 await 之前，本次归属就已经固定
  const epoch = loadEpoch.current();
  const owned = hooks.claim ? hooks.claim(epoch) : true;
  return {
    epoch,
    cancelled,
    owned,
    finish(loaded) {
      return { committed: true, epoch, loaded, cancelled: cancelled() };
    },
  };
}

/* ------------------------------------------------------------------ *
 * 3. 连接成功后的独立布局排程（F10）
 * ------------------------------------------------------------------ */

/**
 * 连接**成功**之后排一次布局保存。
 *
 * 四个刻意的性质：
 * - **生命周期资格先判**（R3-03）：`connectWorkspace` 在发出请求之前记下
 *   `lifecycleToken()`，回来时用 `ownsLifecycle()` 复核。`dispose → attach` 之后
 *   上一代连接的回调**既不放开身份门禁、也不排程**——它属于一个已经不存在的实例
 *   （基线探针 P6）；StrictMode 的活性由 Provider 侧的重新接管保证，不靠这里放水；
 * - 与成员证据**无关**：`verifiedForWrite()` 是不是 null、快照有没有失败，都不影响这次
 *   排程。布局保存走 V1 序列化 + 写入许可，与标记通道是两条独立的路（§9.3 / §10）；
 * - 只有真的拿到工作区摘要才排：`loaded === null`（连不上 / 被取消 / 加载失败）时
 *   界面还没换到新工作区，排一次写入只会写下一份认错工作区的记录；
 * - 先放开身份门禁、再排程：顺序反过来会让这次排程被自己的门禁拦掉。
 *
 * 这不改变恢复门禁（`gate.hold()` / `seal()`）：真正落盘时 `allowsWrite()` 仍会
 * 再判一次，恢复期间的这次排程会被门禁挡住——那是既有契约，不被这里绕过。
 */
export function scheduleAfterConnect(input: {
  loaded: { workspaceKey: string | null } | null;
  /** 本次连接是否仍属于当前生命周期（`bridge.ownsLifecycle(token)`）。 */
  stillCurrent: () => boolean;
  releaseIdentity: () => void;
  schedule: () => void;
}): void {
  // 旧实例的回调必须先被挡住：否则它会放开**当前实例**的身份门禁、替它排一次程
  if (!input.stillCurrent()) return;
  if (input.loaded === null || input.loaded.workspaceKey === null) return;
  input.releaseIdentity();
  input.schedule();
}

/* ------------------------------------------------------------------ *
 * 4. 启动恢复的可取消安排（R3A）
 * ------------------------------------------------------------------ */

/**
 * 把一次启动**推迟到微任务**，并允许在它真正开始之前取消。
 *
 * React 18 StrictMode 在开发环境会同步执行 `mount → effect → cleanup → effect`：
 * 第一次 effect 里直接 `restorer.restore()` 会在随后被 dispose 的生命周期里发出连接，
 * 而第二次 effect 若再补一条裸连接，就会推进 `loadEpoch`、把前一条连接取消掉——
 * 原恢复随即降级成 ui-only，而新连接只加载工作区、不恢复标签（R3A 浏览器红证）。
 *
 * 微任务让 cleanup 有机会在**任何网络请求发出之前**取消第一次模拟挂载的启动。
 * 第二次 effect 的启动落在有效生命周期里，走的是同一条完整恢复路径。
 *
 * 刻意不用毫秒计时器：那是用延时掩盖竞争，且会让"何时真正开始"依赖机器负载。
 * 本函数只负责"什么时候开始"，不负责"要不要开始"（有没有历史记录由调用方判定），
 * 也不重复 `restorer` 自身的单飞 / 终态缓存契约。
 */
export function scheduleBootRestore(start: () => void): () => void {
  let cancelled = false;
  queueMicrotask(() => {
    if (cancelled) return;
    start();
  });
  return () => {
    cancelled = true;
  };
}

/* ------------------------------------------------------------------ *
 * 5. 连接取消的生命周期资格（R3A §5 尾项）
 * ------------------------------------------------------------------ */

/**
 * 一次连接的取消判据：外部取消 / 加载代次过期 / 生命周期不再归属，任一成立即取消。
 *
 * 第三项不可省：连接正文有多个 await，期间 Provider 可能被卸载（StrictMode 的
 * 模拟卸载也算）。`dispose()` 之后回来的响应不能做归属回填、不能放开身份门禁、
 * 不能登记证据、也不能替新实例排程。
 *
 * `attach()` 不会让旧生命周期复活——传入的是**发出连接时**那一次的 token 判定。
 */
export function connectionCancelled(input: {
  externallyCancelled: boolean;
  epochCancelled: boolean;
  /** 本次连接发出时的生命周期是否仍是当前实例。 */
  lifecycleCurrent: boolean;
}): boolean {
  return input.externallyCancelled || input.epochCancelled || !input.lifecycleCurrent;
}

/* ------------------------------------------------------------------ *
 * 6. 重命名的归属（F06）
 * ------------------------------------------------------------------ */

/**
 * 重命名收敛之后，要不要作废旧证据并重新核验？
 *
 * 三个条件缺一不可：
 * 1. Host **真的** `APPLIED`（被拒绝时 Host 一个字节都没改）；
 * 2. **真的发过请求**：同名改名走的是"不发请求、直接回 APPLIED"的合成结果
 *    （`performProjectRename` 的早退分支），Host 结构修订号没有变化，不该失效；
 * 3. 发起归属**仍是**当前归属：旧工作区的 APPLIED 迟到结果不能作废新证据。
 *
 * 刻意**不**看 `backfill`：`backfill: 'stale'` 表示"Host 已应用、只是这一行不再属于
 * 当前列表"（同名项目被别的操作改过 / 该行已消失），Host 侧的结构修订号**确实涨了**，
 * 因此仍然要失效并重新核验。简单丢掉所有 stale 会让标记写入停在 unknown。
 */
export function shouldInvalidateAfterRename(input: {
  outcome: RenameOutcome;
  /** 请求发出那一刻的归属；`null` = 根本没有任何真实请求。 */
  origin: OwnershipOrigin | null;
  /** 收敛时的实时归属（同一份 `captureOwnership()` 取）。 */
  current: OwnershipOrigin;
}): boolean {
  if (input.outcome.status !== 'APPLIED') return false;
  if (input.origin === null) return false;
  const { origin, current } = input;
  /*
   * 生命周期（R3-03）：两边都带代数时要求相等。`dispose → attach` 之后
   * `disposed` 又变回 false、mode / key / epoch 也可能一字未变，只有代数能区分
   * "这条 APPLIED 属于上一代实例"。
   */
  if (
    origin.lifecycle !== undefined &&
    current.lifecycle !== undefined &&
    origin.lifecycle !== current.lifecycle
  ) {
    return false;
  }
  return (
    origin.mode === current.mode &&
    origin.workspaceKey === current.workspaceKey &&
    origin.epoch === current.epoch
  );
}

/** A cancelled restore never gains authority back. A separate read may start
 * only on genuine user takeover, after the old ticket has been retired. */
export function shouldResyncAfterTakeover(input: {
  connected: boolean; published: boolean; externallyCancelled: boolean;
  sameWorld: boolean; identityPending: boolean; pendingOperations: number; tainted: boolean;
}): boolean {
  return !input.connected && input.published && input.externallyCancelled && input.sameWorld
    && !input.identityPending && input.pendingOperations === 0 && !input.tainted;
}
