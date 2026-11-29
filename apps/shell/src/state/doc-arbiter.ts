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
  | { ok: false; errorCode: 'ERR_CLOSE_IN_PROGRESS' | 'ERR_MODE_SWITCHING' };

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

  return {
    beginClose(docId, scope, options) {
      /*
       * 切模式期间不立新的关闭事务：切换自己正在逐格回收 View，交叉执行会让
       * 双方各自摘掉对方刚确认的实例。
       */
      if (lease !== null) return { ok: false, errorCode: 'ERR_MODE_SWITCHING' };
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
    },
  };
}
