/**
 * 视图实例的**生命周期与身份契约**（UI-F03-B3-R1）：纯 TS，不依赖 React / DOM。
 *
 * B3 把"一个文档一个 Host View"拆成了"一个实例一个 Host View"，但留下三个空洞，
 * 它们全都来自同一件事：**异步请求返回时，世界可能已经不是发起时那个世界**。
 *
 * 1. 打开途中用户关了标签、切了模式、换了项目，迟到的响应仍然往状态里写；
 * 2. 关闭途中那个实例被替换（关闭 → 重开 → 同名同组的新实例），旧响应把新的删掉；
 * 3. 释放失败的 Host View 没有留下任何痕迹，只会在下次改名/移动时变成"项目被占用"。
 *
 * 本模块负责把"发起时的身份"变成**可比较的快照**，并给出统一的判定与不变量检查。
 *
 * ## 身份由四层组成，缺一层就会被可复用的名字骗过
 *
 * | 层 | 回答什么问题 | 缺失时的典型误判 |
 * |---|---|---|
 * | 工作区（mode + workspaceMode + workspaceKey） | 还是同一个工作区吗 | 切到 Demo 再切回 Live 被当成"没变" |
 * | 项目 + docId | 还是同一份文件吗 | 两个项目里的 `a.md` 撞车 |
 * | sessionId | 还是同一个 Core 会话吗 | 关闭后重开（新会话）被当成同一次打开 |
 * | **lifecycle** | 还是**同一条文档记录**吗 | demo/测试里 sessionId 确定不变，重开被当成"还是它" |
 *
 * `lifecycle` 是本轮新增的一层：`WorkspaceState.docLifecycle` 为每条文档记录发一个
 * 只增不减的序号，**记录被移除再创建就换号**。它不落盘、不参与序列化，只用于判定
 * "这条记录还是我发起时那一条吗"——这正是 `docId` 与 `sessionId` 都无法回答的问题。
 */
import type {
  ClientMode,
  OrphanViewState,
  WorkspaceState,
} from './types.ts';
import { visibleGroupIds } from './workspace-view-groups.ts';
import {
  hostViewIdForDoc,
  instanceOf,
  instancesOfDoc,
  viewInstanceProblems,
} from './workspace-view-instances.ts';

/* ------------------------------------------------------------------ */
/* 1. 身份快照                                                          */
/* ------------------------------------------------------------------ */

/**
 * 一次异步操作**发起时**捕获的身份。
 *
 * 刻意不包含 `revision` / `buffer` / `dirty`：它们是内容状态，由编辑链自己的
 * 代次（`editEpochs`）与 `canApplyDiskRefresh` 负责；把它们塞进身份会让
 * "用户正常打字"也变成"归属失效"。
 */
export interface ViewOwnership {
  readonly mode: ClientMode;
  readonly workspaceMode: WorkspaceState['workspaceMode'];
  readonly workspaceKey: string | null;
  readonly projectId: string | null;
  readonly docId: string;
  readonly sessionId: string | null;
  /** 文档记录的代次（见模块注释）。 */
  readonly lifecycle: number;
  /** 发起时打算落进的组；`null` = 未分组（纯后台）。 */
  readonly groupId: string | null;
}

/** 归属核验失败的原因。`null` 表示成立。 */
export type OwnershipReason =
  | 'doc-missing'
  | 'mode-changed'
  | 'workspace-changed'
  | 'project-changed'
  | 'session-mismatch'
  | 'session-changed'
  | 'lifecycle-changed';

export interface OwnershipVerdict {
  readonly owned: boolean;
  readonly reason: OwnershipReason | null;
}

/** 文档记录的代次；未知（旧状态、未登记）一律按 0 处理。 */
export function docLifecycleOf(state: WorkspaceState, docId: string): number {
  return state.docLifecycle[docId] ?? 0;
}

/**
 * 捕获发起时的身份；文档记录不存在时返回 `null`（调用方据此直接拒绝，不必发请求）。
 */
export function captureOwnership(
  state: WorkspaceState,
  docId: string,
  groupId: string | null,
): ViewOwnership | null {
  const tab = state.tabs.find((item) => item.docId === docId);
  if (!tab) return null;
  return {
    mode: tab.mode,
    workspaceMode: state.workspaceMode,
    workspaceKey: state.workspaceKey,
    projectId: tab.projectId,
    docId,
    sessionId: tab.sessionId,
    lifecycle: docLifecycleOf(state, docId),
    groupId,
  };
}

/**
 * 核验身份是否仍然成立。
 *
 * `responseSessionId` 是**响应自己**携带的会话：它与发起时的会话不一致，说明这次响应
 * 根本不属于这个文档（典型：请求在途时文档被关闭并重开，Host 给了新会话）。
 * 这种响应既不能绑定，也不能"当成同一份文档的第二个视图"——必须按它自己的
 * sessionId/viewId 释放。
 */
export function verifyOwnership(
  captured: ViewOwnership,
  state: WorkspaceState,
  responseSessionId?: string | null,
): OwnershipVerdict {
  const tab = state.tabs.find((item) => item.docId === captured.docId);
  if (!tab) return { owned: false, reason: 'doc-missing' };
  if (state.mode !== captured.mode) return { owned: false, reason: 'mode-changed' };
  if (state.workspaceMode !== captured.workspaceMode) return { owned: false, reason: 'workspace-changed' };
  if (state.workspaceKey !== captured.workspaceKey) return { owned: false, reason: 'workspace-changed' };
  if ((tab.projectId ?? null) !== captured.projectId) return { owned: false, reason: 'project-changed' };
  if (responseSessionId !== undefined && (responseSessionId ?? null) !== captured.sessionId) {
    return { owned: false, reason: 'session-mismatch' };
  }
  if ((tab.sessionId ?? null) !== captured.sessionId) return { owned: false, reason: 'session-changed' };
  if (docLifecycleOf(state, captured.docId) !== captured.lifecycle) {
    return { owned: false, reason: 'lifecycle-changed' };
  }
  return { owned: true, reason: null };
}

/** 归属失败 → 错误码（供界面提示与测试断言）。 */
export function ownershipErrorCode(reason: OwnershipReason): string {
  switch (reason) {
    case 'doc-missing':
    case 'lifecycle-changed':
    case 'session-changed':
    case 'session-mismatch':
      return 'ERR_OWNER_CHANGED';
    case 'mode-changed':
      return 'ERR_MODE_CHANGED';
    case 'workspace-changed':
      return 'ERR_WORKSPACE_CHANGED';
    case 'project-changed':
      return 'ERR_PROJECT_CHANGED';
  }
}

/* ------------------------------------------------------------------ */
/* 2. 释放或留痕                                                        */
/* ------------------------------------------------------------------ */

/** 只做一件事的关闭端口：把"关一个 View"从客户端类型里解耦，便于故障注入。 */
export interface ViewReleasePort {
  closeDocument(
    sessionId: string,
    viewId: string,
  ): Promise<{ status: string; errorCode?: string | null }>;
}

export interface ReleaseTarget {
  sessionId: string | null;
  viewId: string | null;
  docId: string;
  mode: ClientMode;
  /** 为什么释放：`ownership-lost` / `session-mismatch` / `duplicate-bind` / `restore-cancelled` / `legacy-close-tab`。 */
  reason: string;
}

export interface ReleaseResult {
  /** true = 这个 View 确定已经不在 Host 里了（或本来就不需要释放）。 */
  readonly released: boolean;
  readonly errorCode: string | null;
}

/**
 * 释放一个**不属于任何实例**的 Host View；释放不掉就留下一条可追踪记录。
 *
 * 三条纪律，缺一条就会说谎：
 *
 * 1. **没有身份就不释放**：`sessionId` / `viewId` 任一为空说明这次请求根本没建 View，
 *    直接算"已释放"——不能凭空造一条永远清不掉的待清理记录。
 * 2. **Host 的结论就是结论**：只有 `APPLIED` 才算释放；`REJECTED` 与异常都算没释放。
 * 3. **没释放就留痕**（`RECORD_ORPHAN_VIEW`）：不假装成功、也不静默丢弃。
 *    被拒绝的通常是"最后一个脏视图"，Host 在保护草稿，此时删记录等于丢失线索。
 */
export async function releaseViewOrRecord(
  port: ViewReleasePort,
  target: ReleaseTarget,
  record: (orphan: OrphanViewState) => void,
): Promise<ReleaseResult> {
  if (!target.sessionId || !target.viewId) return { released: true, errorCode: null };
  const keep = (errorCode: string): ReleaseResult => {
    record({
      hostViewId: target.viewId as string,
      sessionId: target.sessionId as string,
      docId: target.docId,
      mode: target.mode,
      reason: target.reason,
      errorCode,
    });
    return { released: false, errorCode };
  };
  try {
    const outcome = await port.closeDocument(target.sessionId, target.viewId);
    if (outcome.status === 'APPLIED') return { released: true, errorCode: null };
    return keep(outcome.errorCode ?? `ERR_CLOSE_${outcome.status}`);
  } catch {
    return keep('ERR_STORAGE_IO');
  }
}

/* ------------------------------------------------------------------ */
/* 3. 统一不变量                                                        */
/* ------------------------------------------------------------------ */

export interface LifecycleReport {
  /** 硬性违规：出现任何一条都说明状态已经不自洽。 */
  readonly problems: string[];
  /**
   * 允许的**过渡态**：Live 实例还没有自己的 Host View。
   *
   * 它只应当出现在"绑定请求在途"这种瞬间。`requireHostView` 打开时这些也算违规——
   * 用来断言"任何一次操作结束后都不许停在假成功状态"。
   */
  readonly pending: string[];
}

export interface LifecycleCheckOptions {
  /** 把 pending 也算成问题（用于操作结束后的严格断言）。 */
  requireHostView?: boolean;
  /** 已关闭但尚未确认释放的 View 是否算问题（默认算）。 */
  allowOrphans?: boolean;
}

/**
 * 全量生命周期检查（测试与调试用，不在 reducer 热路径上）。
 *
 * 它把前几轮分散在 `viewInstanceProblems` / `viewGroupProblems` 里的规则，加上本轮
 * 新增的三条（退役 View 不得复用、Live 实例必须绑定、待清理 View 不得仍被引用）
 * 合成**一份**权威判定，避免"查询入口与关闭入口用不同规则"。
 */
export function viewLifecycleReport(
  state: WorkspaceState,
  options: LifecycleCheckOptions = {},
): LifecycleReport {
  const problems: string[] = [];
  const pending: string[] = [];
  const docIds = new Set(state.tabs.map((tab) => tab.docId));
  problems.push(...viewInstanceProblems(state.viewInstances, docIds));

  const retired = new Set(state.retiredViewIds);
  const groups = Object.values(state.viewGroups);

  for (const [id, instance] of Object.entries(state.viewInstances)) {
    const owners = groups.filter((group) => group.viewInstanceIds.includes(id));
    if (instance.groupId === null) {
      if (owners.length > 0) {
        problems.push(`${id}：未分组实例却出现在组 ${owners.map((g) => g.groupId).join(' / ')} 中`);
      }
    } else if (owners.length !== 1) {
      problems.push(`${id}：应恰好属于一个组，实际 ${owners.length} 个`);
    } else if (owners[0].groupId !== instance.groupId) {
      problems.push(`${id}：组引用（${owners[0].groupId}）与实例的 groupId（${instance.groupId}）不一致`);
    }

    if (instance.hostViewId !== null && retired.has(instance.hostViewId)) {
      problems.push(`${id}：重新挂上了已关闭的 Host View（${instance.hostViewId}）`);
    }

    const tab = state.tabs.find((item) => item.docId === instance.docId);
    if (tab && tab.mode === 'live' && tab.sessionId) {
      if (instance.hostViewId === null) {
        const text = `${id}：Live 实例没有绑定 Host View（文档 ${instance.docId}）`;
        if (options.requireHostView) problems.push(text);
        else pending.push(text);
      }
    }
  }

  for (const group of groups) {
    for (const id of group.viewInstanceIds) {
      if (!(id in state.viewInstances)) problems.push(`组 ${group.groupId} 引用了不存在的实例 ${id}`);
    }
    if (group.activeViewInstanceId !== null) {
      const active = instanceOf(state.viewInstances, group.activeViewInstanceId);
      if (active === null) {
        problems.push(`组 ${group.groupId} 的活动实例不存在（${group.activeViewInstanceId}）`);
      } else if (active.groupId !== group.groupId) {
        problems.push(`组 ${group.groupId} 的活动实例不属于本组`);
      }
    }
  }

  if (!visibleGroupIds(state.layoutTree).includes(state.focusedGroupId)) {
    problems.push(`焦点组 ${state.focusedGroupId} 不在可见布局里`);
  }

  // 兼容投影必须是实例表的派生值（有实例时），不允许自己漂移
  for (const tab of state.tabs) {
    if (instancesOfDoc(state.viewInstances, tab.docId).length === 0) continue;
    const derived = hostViewIdForDoc(state.viewInstances, tab.docId);
    if ((tab.viewId ?? null) !== derived) {
      problems.push(`${tab.docId}：兼容 viewId（${String(tab.viewId)}）与实例表（${String(derived)}）不一致`);
    }
  }

  if (options.allowOrphans !== true) {
    const bound = new Set(
      Object.values(state.viewInstances)
        .map((instance) => instance.hostViewId)
        .filter((viewId): viewId is string => typeof viewId === 'string'),
    );
    for (const orphan of state.orphanViews) {
      if (bound.has(orphan.hostViewId)) {
        problems.push(`待清理 View ${orphan.hostViewId} 仍被某个实例引用（两条记录指向同一个 Host View）`);
      }
    }
  }

  return { problems, pending };
}
