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
 */
import type { WorkspaceAction, WorkspaceState } from './types.ts';

export interface SyncStore {
  /** 当前权威状态。任何异步流程在每次 await 之后都应该重新读它。 */
  getState(): WorkspaceState;
  /** 同步应用一个 action：返回时 `getState()` 已经包含它的效果。 */
  dispatch(action: WorkspaceAction): void;
  /** 已应用的 action 数量（诊断与"两个入口都真的落地了"的测试断言）。 */
  applied(): number;
}

export function createSyncStore(
  reduce: (state: WorkspaceState, action: WorkspaceAction) => WorkspaceState,
  initial: WorkspaceState,
): SyncStore {
  let current = initial;
  let count = 0;
  return {
    getState: () => current,
    dispatch(action) {
      current = reduce(current, action);
      count += 1;
    },
    applied: () => count,
  };
}
