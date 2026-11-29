import { createContext, useCallback, useContext, useMemo, useReducer, useRef } from 'react';
import type { Dispatch, ReactNode } from 'react';
import { INITIAL_STATE, workspaceReducer } from './workspace-reducer';
import { createSyncStore } from './sync-store';
import type { WorkspaceAction, WorkspaceState } from './types';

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

  const dispatch = useCallback<Dispatch<WorkspaceAction>>(
    (action) => {
      store.dispatch(action);
      reduceDispatch(action);
    },
    [store],
  );

  const value = useMemo<WorkspaceContextValue>(
    () => ({ state, dispatch, getState: store.getState }),
    [state, dispatch, store],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace 必须在 WorkspaceProvider 内使用');
  return value;
}
