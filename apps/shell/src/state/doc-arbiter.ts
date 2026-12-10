/**
 * 文档操作仲裁（UI-F03-B3-R2）：**同步**的关闭 / 保存事务状态。
 *
 * 为什么需要它：Provider 的状态是 `useReducer`，`dispatch` 之后要等 React 提交才
 * 可见。所有"先 await 再判定"的关闭/保存逻辑都会因此出现窗口期——
 *
 * - 关闭事务开始时没有立刻立起标记 → 窗口期内还能发起新的绑定/编辑，落地后没人处理；
 * - 用 `tab.saving` 判断"是否正在保存" → 那要等一次渲染，双击就是两次保存；
 * - 关闭结束靠"再读一次状态"判断关完没有 → 同一个 View 被关两次（R1 已证）。
 *
 * 所以这些标记必须放在一个**同步可见**的对象里，与 React 的提交时机无关。
 * 它只是"谁在做什么"的租约，不持有任何 `WorkspaceState`——状态权威仍然只有
 * reducer 一份。
 */

/** 关闭范围：整份文档（所有格子）还是单独一格。 */
export type CloseScope = 'doc' | 'instance';

export interface CloseTransaction {
  readonly docId: string;
  readonly scope: CloseScope;
  /** `scope === 'instance'` 时的目标实例。 */
  readonly viewInstanceId: string | null;
  /** 事务开始时的本地编辑代次：期间被改过就必须中止（草稿优先）。 */
  readonly editEpoch: number;
  /**
   * 事务期间文档被编辑过。
   *
   * 只有**整份关闭**会因此中止：单格关闭不影响另一格与文档记录，用户继续写是正常的。
   */
  interruptedByEdit: boolean;
  /** 已经确认释放的 Host View 数量（如实报告部分关闭）。 */
  released: number;
}

export type BeginCloseResult =
  | { ok: true; tx: CloseTransaction }
  | { ok: false; errorCode: 'ERR_CLOSE_IN_PROGRESS' | 'ERR_MODE_SWITCHING' | 'ERR_SAVE_IN_PROGRESS' };

/**
 * 一次"正在使用某个 Host View"的租约（UI-F03-B4-R2 / B 项）。
 *
 * 编辑请求从选定 View 到真正拿到响应之间隔着网络。这段时间里关闭方如果直接
 * 释放那个 View，这次编辑必然拿到 403（`viewId 与 sessionId 不匹配`）——
 * 用户看到的是"我什么都没做错，输入没同步"。所以：
 *
 * - 编辑方在**发出请求之前**领租约，拿到结论（成功/失败/异常）后一定归还；
 * - 关闭方在**发 close 之前**等这个 View 空闲（有界），等不到就明确拒绝关闭
 *   而不是赌一把。
 *
 * 它只是一个引用计数，不持有状态权威，也不参与"关得成不成功"的判定。
 */
export interface ViewUseLease {
  readonly docId: string;
  readonly hostViewId: string;
}

/**
 * 模式切换的**租约**（R3 / C 项）。
 *
 * 切模式不是一次 dispatch：它要先回收每个格子的 Host View（多次 await），那段窗口
 * 里如果还能自由发起打开/保存/关闭，就会与"正在被拆除的旧工作区"抢同一份状态。
 * 租约必须在**第一个 await 之前**立起，并且是同步可见的。
 *
 * 两条退出方式：
 * - 提交：`SET_MODE` 之前调用方完成回收，`endModeSwitch` 释放租约；
 * - 中止：期间有编辑被接受（草稿优先）或 Host 拒绝关闭，调用方**不**派发 `SET_MODE`，
 *   已关闭的格子回滚为 pending（见 `UNBIND_VIEW_INSTANCE`），草稿与队列全部保留。
 */
export interface ModeLease {
  /** 立租约时推进到的模式代次。 */
  readonly epoch: number;
  /** 期间有编辑被接受：切换必须中止。 */
  interruptedByEdit: boolean;
  /** 中止原因（已经中止时为非 null，给提示与日志用）。 */
  abortReason: string | null;
}

export type BeginModeSwitchResult =
  | { ok: true; lease: ModeLease }
  | { ok: false; errorCode: 'ERR_MODE_SWITCH_IN_PROGRESS' };

export interface DocArbiter {
  /**
   * 立起关闭事务。**同步**，必须在任何 await 之前调用。
   *
   * 同一份文档已经有事务时明确拒绝（`ERR_CLOSE_IN_PROGRESS`）——两次关闭交叉
   * 执行只会互相摘对方的实例。
   */
  beginClose(
    docId: string,
    scope: CloseScope,
    options?: { viewInstanceId?: string | null; editEpoch?: number },
  ): BeginCloseResult;
  /** 结束事务（成功、拒绝、失败、异常都要走这里）。 */
  end(tx: CloseTransaction): void;
  /** 这份文档是否有整份关闭在进行。 */
  isDocClosing(docId: string): boolean;
  /** 这一格是否正在被单独关闭。 */
  isInstanceClosing(viewInstanceId: string): boolean;
  /** 这份文档当前的事务（整份优先）。 */
  transactionOf(docId: string): CloseTransaction | null;
  /**
   * 记一次**已经被接受**的编辑。返回 true 表示它打断了一个整份关闭。
   *
   * 调用方不需要因此回滚输入：草稿永远优先，关闭会自己中止。
   *
   * R3：它同时也会打断进行中的**模式切换**——切模式会清空标签，此时接受的输入
   * 如果被静默丢弃，就是"已经接受的输入被清空"。切换自己会看到这个标记并中止。
   */
  noteEdit(docId: string): boolean;
  /**
   * 同步的保存锁。已经在保存 / 正在关闭 / 正在切模式 → 返回 false（调用方必须明确拒绝）。
   *
   * R3：调用方**必须**处理返回值——忽略它就等于"保存与切换/关闭同时进行"。
   */
  beginSave(docId: string): boolean;
  endSave(docId: string): void;
  isSaving(docId: string): boolean;
  /**
   * 记下"这个 Host View 已经释放过了"。
   *
   * 提交延迟期间重复点关闭会再次走到"关这个 View"，而 Host 对已关闭的 View 回 403
   * （`viewId 与 sessionId 不匹配`）。这是**已经发生的事实**，与状态是否提交无关，
   * 所以记在这里，而不是等下一次渲染。
   */
  markReleased(hostViewId: string): void;
  isReleased(hostViewId: string): boolean;
  /**
   * 领一个 Host View 的**使用租约**（R2 / B 项）。`hostViewId` 为 null 时返回 null。
   *
   * 编辑方在发请求前领、拿到结论后归还。关闭方据此知道"这个 View 还有人用"。
   */
  beginViewUse(docId: string, hostViewId: string | null): ViewUseLease | null;
  endViewUse(lease: ViewUseLease | null): void;
  /** 这个 View 上是否有在途编辑。 */
  isViewInUse(hostViewId: string): boolean;
  /**
   * 等这个 View 上的在途编辑结束（**有界**）。
   *
   * 返回 `true` = 已经空闲（或本来就没有人用）；`false` = 超时仍在用。
   * 有界是死锁防线：编辑队列可能正在等一次网络响应，关闭不能无限期挂在它后面。
   */
  awaitViewIdle(hostViewId: string | null, timeoutMs?: number): Promise<boolean>;
  /**
   * 立起模式切换租约并推进模式代次（R3 / C 项）。**同步**，必须在第一个 await 之前。
   *
   * 返回值必须被处理：已有租约时明确拒绝（`ERR_MODE_SWITCH_IN_PROGRESS`）。
   */
  beginModeSwitch(): BeginModeSwitchResult;
  /** 当前租约；没有切换在进行时为 null。 */
  modeLease(): ModeLease | null;
  /** 切换是否正在进行（同步可见，入口层用它拒绝新操作）。 */
  isModeSwitching(): boolean;
  /** 中止切换（保留租约到 `endModeSwitch`，便于收尾时仍能看到"正在切换"）。 */
  abortModeSwitch(lease: ModeLease, reason: string): void;
  /** 结束租约（成功、中止、异常都要走这里）。 */
  endModeSwitch(lease: ModeLease): void;
  modeEpoch(): number;
  /** 全部清空（切模式/卸载时用）。 */
  reset(): void;
}

export function createDocArbiter(): DocArbiter {
  /** `docId → 事务`。同一文档同时只允许一个。 */
  const closeTransactions = new Map<string, CloseTransaction>();
  const saving = new Set<string>();
  /** 已确认释放的 View。上界很小：只用来挡住"提交延迟期间的重复关闭"。 */
  const released = new Set<string>();
  const MAX_RELEASED = 256;
  let modeEpoch = 0;
  /** 当前模式切换租约（同时只允许一个）。 */
  let lease: ModeLease | null = null;
  /** `hostViewId → 在途使用计数`（编辑请求；保存也领一份）。 */
  const viewUses = new Map<string, number>();
  /** 等待某个 View 空闲的收尾函数（计数归零时统一唤醒）。 */
  const viewIdleWaiters = new Map<string, Array<() => void>>();

  const drainIdleWaiters = (hostViewId: string): void => {
    const waiters = viewIdleWaiters.get(hostViewId);
    if (waiters === undefined) return;
    viewIdleWaiters.delete(hostViewId);
    for (const resolve of waiters) resolve();
  };

  return {
    beginClose(docId, scope, options) {
      /*
       * 切模式期间不立新的关闭事务：切换自己正在逐格回收 View，交叉执行会让
       * 双方各自摘掉对方刚确认的实例。
       */
      if (lease !== null) return { ok: false, errorCode: 'ERR_MODE_SWITCHING' };
      /*
       * 保存与关闭**双向互斥**（R2 / D 项）。
       *
       * `beginSave` 早就拒绝"有关闭事务"了；反方向一直是空的——关闭可以踩进一次
       * 正在写盘的保存里，把保存正在用的那个 View 拆掉。写盘拿到 403 只是表象，
       * 真正的问题是"保存的结论已经不可信"。
       */
      if (saving.has(docId)) return { ok: false, errorCode: 'ERR_SAVE_IN_PROGRESS' };
      if (closeTransactions.has(docId)) return { ok: false, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
      if (scope === 'instance') {
        const viewInstanceId = options?.viewInstanceId ?? null;
        if (viewInstanceId === null) return { ok: false, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
        for (const tx of closeTransactions.values()) {
          if (tx.scope === 'instance' && tx.viewInstanceId === viewInstanceId) {
            return { ok: false, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
          }
        }
      }
      const tx: CloseTransaction = {
        docId,
        scope,
        viewInstanceId: options?.viewInstanceId ?? null,
        editEpoch: options?.editEpoch ?? 0,
        interruptedByEdit: false,
        released: 0,
      };
      closeTransactions.set(docId, tx);
      return { ok: true, tx };
    },

    end(tx) {
      if (closeTransactions.get(tx.docId) === tx) closeTransactions.delete(tx.docId);
    },

    isDocClosing(docId) {
      const tx = closeTransactions.get(docId);
      return tx !== undefined && tx.scope === 'doc';
    },

    isInstanceClosing(viewInstanceId) {
      for (const tx of closeTransactions.values()) {
        if (tx.scope === 'instance' && tx.viewInstanceId === viewInstanceId) return true;
      }
      return false;
    },

    transactionOf(docId) {
      return closeTransactions.get(docId) ?? null;
    },

    noteEdit(docId) {
      /*
       * 切换租约先记：草稿优先的判定与"这份文档有没有关闭事务"无关——
       * 切模式会把所有标签一起清掉，任何一次已接受的输入都必须能拦住它。
       */
      if (lease !== null && lease.abortReason === null) {
        lease.interruptedByEdit = true;
      }
      const tx = closeTransactions.get(docId);
      if (tx === undefined || tx.scope !== 'doc') return false;
      tx.interruptedByEdit = true;
      return true;
    },

    beginSave(docId) {
      if (saving.has(docId)) return false;
      if (closeTransactions.has(docId)) return false;
      // 切换期间不开始保存：写盘与"回收 Host View"会抢同一个 View
      if (lease !== null) return false;
      saving.add(docId);
      return true;
    },

    endSave(docId) {
      saving.delete(docId);
    },

    isSaving(docId) {
      return saving.has(docId);
    },

    markReleased(hostViewId) {
      released.add(hostViewId);
      if (released.size > MAX_RELEASED) {
        const oldest = released.values().next().value;
        if (oldest !== undefined) released.delete(oldest);
      }
    },

    isReleased(hostViewId) {
      return released.has(hostViewId);
    },

    beginViewUse(docId, hostViewId) {
      if (hostViewId === null || hostViewId === '') return null;
      viewUses.set(hostViewId, (viewUses.get(hostViewId) ?? 0) + 1);
      return { docId, hostViewId };
    },

    endViewUse(target) {
      if (target === null) return;
      const next = (viewUses.get(target.hostViewId) ?? 0) - 1;
      if (next <= 0) {
        viewUses.delete(target.hostViewId);
        drainIdleWaiters(target.hostViewId);
        return;
      }
      viewUses.set(target.hostViewId, next);
    },

    isViewInUse(hostViewId) {
      return (viewUses.get(hostViewId) ?? 0) > 0;
    },

    async awaitViewIdle(hostViewId, timeoutMs = 2000) {
      if (hostViewId === null || (viewUses.get(hostViewId) ?? 0) === 0) return true;
      const key = hostViewId;
      await new Promise<void>((resolve) => {
        const list = viewIdleWaiters.get(key) ?? [];
        let timer: ReturnType<typeof setTimeout> | null = null;
        const done = (): void => {
          if (timer !== null) clearTimeout(timer);
          resolve();
        };
        /*
         * 每个等待者都上定时器：超时后把自己从名单里摘掉再返回。
         * 不依赖"计数归零"这一条路径，否则一次卡死的请求会让关闭永远等下去。
         */
        timer = setTimeout(() => {
          const current = viewIdleWaiters.get(key);
          if (current !== undefined) {
            const left = current.filter((fn) => fn !== done);
            if (left.length === 0) viewIdleWaiters.delete(key);
            else viewIdleWaiters.set(key, left);
          }
          done();
        }, timeoutMs);
        list.push(done);
        viewIdleWaiters.set(key, list);
      });
      return (viewUses.get(hostViewId) ?? 0) === 0;
    },

    beginModeSwitch() {
      if (lease !== null) return { ok: false, errorCode: 'ERR_MODE_SWITCH_IN_PROGRESS' };
      modeEpoch += 1;
      const begun: ModeLease = {
        epoch: modeEpoch,
        interruptedByEdit: false,
        abortReason: null,
      };
      lease = begun;
      return { ok: true, lease: begun };
    },

    modeLease() {
      return lease;
    },

    isModeSwitching() {
      return lease !== null;
    },

    abortModeSwitch(target, reason) {
      if (lease !== target) return;
      target.abortReason = reason;
    },

    endModeSwitch(target) {
      if (lease === target) lease = null;
    },

    modeEpoch() {
      return modeEpoch;
    },

    reset() {
      closeTransactions.clear();
      saving.clear();
      released.clear();
      lease = null;
      viewUses.clear();
      /* 等待者必须被唤醒：否则切模式后的收尾会挂在一次不存在的编辑上。 */
      for (const key of [...viewIdleWaiters.keys()]) drainIdleWaiters(key);
    },
  };
}
