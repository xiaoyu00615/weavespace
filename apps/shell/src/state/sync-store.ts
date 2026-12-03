/**
 * 工作区状态的**唯一同步提交入口**（UI-F03-B3-R3 / D 项）：纯 TS，不依赖 React。
 *
 * ## 为什么需要它
 *
 * R2 把"派发后立刻读状态"的问题修在了 `DocumentActionsProvider` 里：它自己维护一份
 * `stateRef` 镜像，并在同一个 `useCallback` 里既改镜像又调 `useReducer`。这在
 * **一个** Provider 内是对的，但状态有**两个**入口：
 *
 * - `DocumentActionsProvider` 包过的 dispatch（有镜像）；
 * - 任何组件直接用 `useWorkspace().dispatch`（没有镜像）。
 *
 * 后者一旦派发了影响文档生命周期的 Action（关闭标签、切布局、删记录），镜像就落后
 * 一拍。只要有人在这之后读 `getState()`，读到的就是"上一次渲染的快照"——正是 R2 在
 * 浏览器里抓到的那个缺陷的另一种形态（恢复时 `ERR_DOCUMENT_NOT_FOUND`）。
 *
 * ## 解决方式：一个权威、一个订阅
 *
 * - **权威**：这里的 `store`。它是同步可见的，`dispatch` 返回时 `getState()` 已经包含
 *   这次 action 的效果。
 * - **订阅**：React 的 `useReducer`。它折叠同一串 action（同一个纯 reducer、同一个初始
 *   状态），因此渲染出来的状态与 `getState()` 恒等；组件靠它重渲染。
 *
 * 刻意不做的事：
 * - 不维护第二份历史、不支持回放，也不允许旁路写入；
 * - 不在渲染时"用渲染快照覆盖权威"——那会让一个稍早的渲染把尚未提交的效果抹掉。
 *
 * 两者都从同一个初始状态出发、按同一顺序折叠同一批 action，所以不存在漂移；
 * 即使将来出现漂移，判据也只有一条：**逻辑读 `getState()`，不读渲染快照**。
 *
 * ## TASK-3E-4-R2 / F01：通用同步提交订阅
 *
 * React effect 只能观察"渲染之后"的状态，批处理会把 `A→B→A` 这样的连续提交折叠成
 * 一次渲染——中间那一拍从未被任何 effect 看到，于是 ABA（换过一轮又变回来）在
 * 归属判断上完全不可见。状态本身的提交是同步的，因此订阅也必须挂在**提交点**上：
 *
 * - 每次真实 reducer 提交之后**同步**通知，`dispatch` 返回之前一定已经通知完；
 * - 通知时 `getState()` 已返回本次提交后的权威状态（监听者读到的就是新状态）；
 * - 支持取消订阅（返回的函数幂等）；
 * - **观察者异常**：捕获后交给 `onListenerError`，不打断提交、不影响其他观察者。
 *   提交已经发生，让一次诊断/失效逻辑的异常把 dispatch 变成"半成功"是不可接受的；
 * - **清理**：通知期间取消订阅是安全的（迭代的是注册快照，且退订后尚未被调用的
 *   观察者会被跳过）。没有"取消之后还被叫一次"的窗口。
 *
 * ## TASK-3E-4-R3 / R3-04：重入契约（从"允许深度优先"改为"拒绝"）
 *
 * R2 的写法**允许**观察者在回调里再次 `dispatch`，并按深度优先立即通知。那会带来一个
 * 无法在 SyncStore 内部修复的分叉：观察者拿到的是 `(previous, current)` 这两个**参数**，
 * 但 `getState()` 已经是更深那次提交之后的状态；后续观察者还会先看到更晚的提交、
 * 再看到本次提交（旧 Suite 137 S5 断言的 `['A1','A:2','B:2','B:1']` 就是它）。
 * 一旦某个观察者用 `getState()` 而不是参数做判定，它看到的世界与 `current` 不一致。
 *
 * 因此现在采用**最小安全契约**：**同步提交观察者不得在通知期间重新提交工作区 action。**
 *
 * - 重入在下一次 reducer 执行**之前**被拒绝（抛 `ReentrantDispatchError`），
 *   因此不会出现"重入 action 只写进一侧状态"；
 * - 外层提交**已经完成**，不会被重入拒绝影响（`getState()` / `applied()` 都是外层那次）；
 * - 重入抛出的异常由通知循环捕获并交给 `onListenerError`，**其他观察者照常收到**；
 * - 正常（非重入）的 `dispatch` 完全不受影响；
 * - 错误报告钩子自己抛异常也不会中断已提交状态的通知流程。
 *
 * 这不是"禁止一切重入能力"的口号：`WorkspaceProvider.dispatch` 是"先 `store.dispatch`
 * 再交给 React"，重入被拒绝后 React 那一侧也不会应用它——两边的顺序因此**恒等**。
 *
 * 这个模块保持**通用**：不 import 任何 DR01 业务模块（verified-projects / coordinator /
 * 标记存储），只认识 `WorkspaceState` 与 `WorkspaceAction`。
 */
import type { WorkspaceAction, WorkspaceState } from './types.ts';

/**
 * 一次真实提交的通知参数。
 *
 * - `previous` / `current`：本次 action **之前**与**之后**的权威状态（同一个 reducer 的
 *   两次相邻输出）；
 * - `action`：触发这次提交的 action。
 */
export type SyncListener = (
  previous: WorkspaceState,
  current: WorkspaceState,
  action: WorkspaceAction,
) => void;

export interface SyncStore {
  /** 当前权威状态。任何异步流程在每次 await 之后都应该重新读它。 */
  getState(): WorkspaceState;
  /** 同步应用一个 action：返回时 `getState()` 已经包含它的效果。 */
  dispatch(action: WorkspaceAction): void;
  /** 已应用的 action 数量（诊断与"两个入口都真的落地了"的测试断言）。 */
  applied(): number;
  /**
   * 订阅**同步提交**事件；返回取消订阅函数（幂等）。
   *
   * 不返回"当前快照"：调用方需要当前状态就自己 `getState()`——多一条返回值只会让人
   * 以为订阅处拿到的是一份"更权威"的副本。
   */
  subscribe(listener: SyncListener): () => void;
}

/**
 * 同步提交观察者在通知期间又发起了 `dispatch`。
 *
 * 为什么抛而不是静默丢弃：静默丢弃会让调用方以为"提交成功了"，与静默回滚一样危险。
 * 抛出后由通知循环捕获并交给 `onListenerError`，外层提交保持完整。
 */
export class ReentrantDispatchError extends Error {
  readonly code = 'ERR_SYNC_STORE_REENTRANT';
  constructor() {
    super('sync-store: 同步提交观察者不得在通知期间重新提交工作区 action');
    this.name = 'ReentrantDispatchError';
  }
}

export interface SyncStoreOptions {
  /**
   * 观察者抛出异常时的处理。缺省打到 `console.error`。
   *
   * 刻意**不**重新抛给 dispatch 的调用方：提交已经落地，把异常抛出去只会让调用方
   * 以为"这次提交没成功"，而实际上状态已经变了。
   */
  onListenerError?: (error: unknown, action: WorkspaceAction) => void;
}

export function createSyncStore(
  reduce: (state: WorkspaceState, action: WorkspaceAction) => WorkspaceState,
  initial: WorkspaceState,
  options: SyncStoreOptions = {},
): SyncStore {
  let current = initial;
  let count = 0;
  /** 正在通知观察者：此刻拒绝任何重入提交（R3-04）。 */
  let notifying = false;
  const listeners = new Set<SyncListener>();
  const report =
    options.onListenerError ??
    ((error: unknown): void => {
      // eslint-disable-next-line no-console
      console.error('[sync-store] 状态观察者抛出异常（提交已落地，未回滚）', error);
    });

  return {
    getState: () => current,
    dispatch(action) {
      /*
       * 重入拒绝必须在 **reducer 执行之前**：这样重入 action 一个字段都不会写进权威，
       * 也就不可能出现"只有 store 变了、React 没应用"这种半截状态（R3-04）。
       */
      if (notifying) throw new ReentrantDispatchError();
      const previous = current;
      const next = reduce(previous, action);
      // 先提交，再通知：观察者读到的 `getState()` 必须已经是新状态
      current = next;
      count += 1;
      if (listeners.size === 0) return;
      // 迭代注册快照：通知期间的订阅 / 退订不会让本次通知漏发或重复发
      notifying = true;
      try {
        for (const listener of [...listeners]) {
          if (!listeners.has(listener)) continue; // 已被退订：不再通知
          try {
            listener(previous, next, action);
          } catch (error) {
            /*
             * 错误报告钩子自己也可能抛（诊断代码往往依赖外部资源）。它绝不能成为
             * "后半截观察者收不到通知"的理由——那是已提交状态的通知流程。
             */
            try {
              report(error, action);
            } catch {
              /* 钩子异常到此为止：提交与其余通知都不受影响 */
            }
          }
        }
      } finally {
        notifying = false;
      }
    },
    applied: () => count,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
