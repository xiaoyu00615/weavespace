/**
 * 生产装配（UI-F03-B3-R2 / A 项）：把 `DocumentActionsContext` 里那两个
 * "只做转发"的入口搬到这里。
 *
 * 为什么不是继续写在 Provider 里：它们是**装配**而不是 UI，而 `.tsx` 在本仓库
 * 无法被 `node:test` 导入（没有 JSX 变换）。R1 的缺陷恰恰就在这里——测试夹具
 * 传了 `isCurrent` / `activate`，生产装配却只转发 `(docId, groupId)`，于是
 * "恢复 token 失效后不得绑定/激活""迟到响应不得抢焦点"这两条在真实页面里
 * 根本没生效，而单测全绿。
 *
 * 因此装配必须是纯 TS 函数，并且**原样转发**选项对象：
 * 选项在动作层才有语义（响应回来后才判定），任何一层丢了它，语义就静默消失。
 */
import type { OpenInGroupOptions, OpenInGroupOutcome } from './view-instance-actions.ts';

/** 只依赖真正用到的能力，测试可以传一个最简实现。 */
export interface WorkspaceWiringDeps {
  instanceActions: {
    openInGroup(
      docId: string,
      groupId: string,
      options?: OpenInGroupOptions,
    ): Promise<OpenInGroupOutcome>;
  };
}

export interface WorkspaceWiring {
  /** 给 `createDocumentOpener` 的 `deps.openInGroup`。 */
  openInGroup(
    docId: string,
    groupId: string,
    options?: OpenInGroupOptions,
  ): Promise<OpenInGroupOutcome>;
  /** 给 `createWorkspaceRestorer` 的 `deps.openViewInGroup`。 */
  openViewInGroup(
    docId: string,
    groupId: string,
    options?: { isCurrent?: () => boolean },
  ): Promise<boolean>;
}

export function createWorkspaceWiring(deps: WorkspaceWiringDeps): WorkspaceWiring {
  return {
    openInGroup(docId, groupId, options) {
      return deps.instanceActions.openInGroup(docId, groupId, options);
    },

    /**
     * 恢复流程要的是布尔结论，但**判定时机**在动作层：
     * - `activated`：这一格本来就有可用的 Host View，没有新建；
     * - `created`：真的建了第二个 Host View。
     *
     * `rejected` / `failed` 一律 false——调用方据此退化为 `SET_PANE_TAB`，
     * 而不是假装那一格已经有独立视图。
     */
    async openViewInGroup(docId, groupId, options) {
      const outcome = await deps.instanceActions.openInGroup(docId, groupId, options);
      return outcome.status === 'activated' || outcome.status === 'created';
    },
  };
}
