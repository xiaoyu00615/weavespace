import { createContext, useCallback, useContext, useMemo, useReducer, useRef } from 'react';
import type { Dispatch, ReactNode } from 'react';
import { INITIAL_STATE, workspaceReducer } from './workspace-reducer';
import { createSyncStore } from './sync-store';
import type { SyncListener } from './sync-store';
import type { WorkspaceAction, WorkspaceState } from './types';

/**
 * 通用同步提交订阅（TASK-3E-4-R2 / F01）。
 *
 * 类型保持**通用**：只认识 `WorkspaceState` / `WorkspaceAction`，不引用任何 DR01
 * 业务模块。业务侧（`DocumentActionsProvider`）自己决定"哪几个维度变了要作废证据"。
 */
export type WorkspaceSubscribe = (listener: SyncListener) => () => void;

interface WorkspaceContextValue {
  /** 渲染用的状态快照（React 提交后的值）。逻辑判断请用 `getState()`。 */
  state: WorkspaceState;
  /**
   * **唯一**的状态提交入口（R3 / D 项）。
   *
   * 所有影响文档生命周期的 Action 都必须走这里：它在同一拍更新权威状态，
   * 因此 `dispatch(action)` 返回后 `getState()` 已经包含这次效果，不必等渲染。
   */
  dispatch: Dispatch<WorkspaceAction>;
  /** 同步读取权威状态（与 `dispatch` 同一拍可见）。 */
  getState: () => WorkspaceState;
  /**
   * 订阅**每一次真实 reducer 提交**（同步、与 React 是否渲染无关）。
   *
   * 存在的理由只有一个：批处理会把连续提交折叠成一次渲染，任何基于 `useEffect`
   * 的观察都会**漏看中间那一拍**，从而无法识别 ABA 这类"换过一轮又变回来"的变化。
   * 订阅点必须在提交点上。
   */
  subscribe: WorkspaceSubscribe;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

/**
 * 状态权威在 `store` 里，React 只是它的渲染订阅者。
 *
 * 关键点：**不要**在渲染时把 `state` 写回 `store`。渲染可能来自一次无关的父更新，
 * 那一拍拿到的 `state` 虽然是"已提交值"，但把渲染快照反写进权威会让"尚未提交的
 * 事务状态"被一个更早的快照覆盖。两者折叠的是同一串 action，本来就不会分叉。
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<ReturnType<typeof createSyncStore> | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createSyncStore(workspaceReducer, INITIAL_STATE);
  }
  const store = storeRef.current;
  const [state, reduceDispatch] = useReducer(workspaceReducer, INITIAL_STATE);

  /**
   * 先提交权威，再交给 React 应用。
   *
   * 顺序不能反过来：`getState()` 必须在 `dispatch` 返回时就包含这次效果。
   *
   * **重入契约**（TASK-3E-4-R3 / R3-04）：`store.dispatch` 在"正在通知观察者"期间会抛
   * `ReentrantDispatchError`，此时下面这行之后的 `reduceDispatch` **不会**执行——
   * 两边的顺序因此恒等：要么两边都应用，要么两边都不应用（绝不出现只写了一侧）。
   * 同步提交观察者本来就不该重入；这条契约把"不该"变成"不能"。
   */
  const dispatch = useCallback<Dispatch<WorkspaceAction>>(
    (action) => {
      store.dispatch(action);
      reduceDispatch(action);
    },
    [store],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({ state, dispatch, getState: store.getState, subscribe: store.subscribe }),
    [state, dispatch, store],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace 必须在 WorkspaceProvider 内使用');
  return value;
}

/**
 * 只取"同步提交订阅"这一个能力。
 *
 * 单独成 hook 而不是塞进 `useWorkspace()` 的解构里：`DocumentActionsProvider` 的那一行
 * `const { state, dispatch, getState } = useWorkspace()` 是既有契约（Suite 119 用它
 * 断言"必须复用同一个入口"），订阅是**额外**能力，不该去动那行。
 */
export function useWorkspaceSubscription(): WorkspaceSubscribe {
  return useWorkspace().subscribe;
}
