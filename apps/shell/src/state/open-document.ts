/**
 * 打开文档的编排（S9-B / G2 / G2-R1）。
 *
 * 为什么单独成模块：这段逻辑是纯异步流程（不依赖 React 渲染），但又是**真正被
 * `DocumentActionsContext` 调用的实现**。抽出来以后可以在 Node 里用真实 Host +
 * 真实 reducer 驱动完整调用链，验证"旧响应不覆盖新编辑""临时 View 必须释放"
 * "模式切换后旧响应不得插入另一个工作区"这些时序问题，而不是只测一个纯函数。
 *
 * 三条不变量：
 * 1. 只有「归属未变 + 请求期间没有本地编辑 + 版本未推进」时才允许用磁盘内容回填；
 * 2. 任何为完成操作而临时创建的 View，要么被标签接管，要么立刻释放（不泄漏）；
 * 3. 结果只能写回发起时的那个工作区/文档：模式切走、标签关掉、项目切走都丢弃。
 */
import type { DocumentSnapshot, WeaveSpaceClient } from '../client/client-api.ts';
import { chunkReclaimPaths } from '../../../../packages/protocol/index.ts';
import type { ClientMode } from './types.ts';
import {
  canApplyDiskRefresh,
  extensionOfPath,
  isProjectOpenable,
  isResponseOwnerCurrent,
  makeDocId,
} from './doc-identity.ts';
import type {
  DocTab,
  OrphanViewState,
  ResourceNodeState,
  WorkspaceAction,
  WorkspaceState,
} from './types.ts';
import { activeInstanceIdInGroup, visibleGroupIds } from './workspace-view-groups.ts';
import {
  hostViewIdForDoc,
  instanceFor,
  allocateViewInstanceId,
} from './workspace-view-instances.ts';
import { releaseViewOrRecord } from './view-lifecycle.ts';
import { workspaceReducer } from './workspace-reducer.ts';

/** 本地编辑代次：纯 UI 计数，用来识别"读取请求期间用户又敲了字"。 */
export interface EditEpochs {
  of(docId: string): number;
  bump(docId: string): number;
  forget(docId: string): void;
  clear(): void;
}

/** 由调用方（Provider）提供的依赖；测试里可用真实 reducer 构造一份。 */
export interface OpenDocumentDeps {
  getState(): WorkspaceState;
  /** 当前工作区模式。必须同步可读（切换模式时要早于渲染生效）。 */
  getMode(): ClientMode;
  dispatch(action: WorkspaceAction): void;
  clientFor(mode: ClientMode): WeaveSpaceClient;
  editEpochs: EditEpochs;
  /**
   * 这份文档是否正在关闭（R2 / B 项）。
   *
   * 必须来自**同步**仲裁器：读 `state.tabs` 是提交后的视图，关闭开始的那一拍
   * 还看不到任何变化，于是打开请求照样发出去、照样建 View。
   */
  isDocClosing?(docId: string): boolean;
  /**
   * 是否正在切换工作区模式（R3 / C 项）。
   *
   * 切换期间会逐格归还 Host View，这时新开出来的 View 会在几百毫秒后变成孤儿。
   * 必须在同步段就明确拒绝，而不是靠"响应回来时模式已经变了"事后释放。
   *
   * R4 / B9：**后台打开（启动恢复）同样要被拒绝**——租约不区分调用者。
   */
  isModeSwitching?(): boolean;
  /**
   * 工作区代次（R3 / B 项）：切模式、重连、重新加载工作区都会推进。
   *
   * 为什么不能只比 `mode` 字符串：`Live → Demo → Live` 之后 `mode` 又变回 `live`，
   * 字符串相等但**已经是另一个工作区**；`workspaceKey` 也有 A→B→A 的往返。
   * 只有单调递增的代次能证明"这一轮不是刚才那一轮"。
   */
  workspaceEpoch?(): number;
  /**
   * 本页面此刻是否处于**启动恢复**中（UX-02C-02-R1.2）。
   *
   * 只有这个窗口内的打开才允许回收"本页面上轮遗留的 View"：
   * - 恢复自己的后台打开：重开同一资源，旧 View 已无人持有；
   * - 用户接管恢复时的普通打开：它打开的文件本来就在待恢复列表里，旧 View
   *   同样已经没人关了（被接管后恢复不会再重开它）。
   *
   * 窗口之外一律不回收——否则会把当前标签正在用的 View 当成遗留物关掉
   * （这正是 R1.1 修掉的缺陷）。
   */
  isRestoring?(): boolean;
  /**
   * 把一份**已经打开**的文档放进某个组，并为这一格建立（或复用）它的 Host View
   * （UI-F03-B3-R1）。
   *
   * 为什么编排层需要它：`openNode` 遇到"文档已经开着"时只走状态层，而第二格真正的
   * Host View 必须由实例动作去开（那里有单飞、归属核验与释放留痕）。缺省不注入时
   * 退化为"只建 pending 实例"——那是 B3 的行为，也是本轮的修复对象。
   */
  openInGroup?(
    docId: string,
    groupId: string,
    options?: { activate?: boolean; activateWhen?: () => boolean; isCurrent?: () => boolean },
  ): Promise<{
    status: 'activated' | 'created' | 'rejected' | 'failed';
    hostViewId: string | null;
    errorCode: string | null;
  }>;
}

export interface DocumentOpener {
  /**
   * 打开（或激活并刷新）一个节点。
   *
   * `options.background`（S11-C）：只登记标签，**绝不**改动当前窗格与焦点，
   * 也不去刷新一个已经存在的标签。启动恢复走的就是这条路——恢复不是用户点击。
   */
  openNode(
    node: ResourceNodeState,
    projectId?: string | null,
    options?: OpenNodeOptions,
  ): Promise<OpenNodeResult>;
  /**
   * 手动刷新的**文档部分**（S11-UX-01A）：检查该项目下已打开文档的磁盘变化。
   *
   * 只做"检查 + 安全同步干净标签 + 报告有草稿的文件"，绝不丢草稿、绝不自动 reload。
   */
  refreshOpenTabs(projectId: string | null): Promise<OpenTabsRefreshReport>;
  /** 本地编辑发生：推进代次，使在途的磁盘读取失效。 */
  noteLocalEdit(docId: string): void;
  /** 标签关闭：丢弃该文档的编辑代次。 */
  forget(docId: string): void;
  /** 切换工作区：所有在途读取与代次都作废。 */
  reset(): void;
  /** 当前在途打开数（诊断/测试用）。 */
  pendingOpens(): number;
  /**
   * 回收**本页面**遗留的 View（UX-02C-02-R1.2 / R1.3）：恢复时那些没能重开的
   * 文件只能靠这条通道清理，否则会永久拦住改名/移动。
   *
   * 只关闭、不打开、不读盘、不动草稿。与打开共享同一条串行链，因此
   * 它与"某个正在进行的打开"之间不存在"把刚建好的 View 当成遗留物"的窗口。
   *
   * 超过协议上限（`MAX_RECLAIM_PATHS`）时**按上限分批**：某批失败不影响其它
   * 批次，失败规模计入返回值，绝不静默跳过（R1.3-02）。
   */
  reclaimStaleViews(entries: readonly ReclaimEntry[]): Promise<ReclaimSummary>;
}

export interface ReclaimEntry {
  projectId: string | null;
  path: string;
}

/**
 * 一次回收动作的结果（UX-02C-02-R1.3）。
 *
 * 三者互斥且穷尽："关掉了"、"被拒绝保留（保护脏草稿）"、"没能尝试/没成功"。
 * `failed` 不允许被当成 0 处理——不可观察的失败等于把阻塞丢给用户下次改名时才发现。
 */
export interface ReclaimSummary {
  /** 已关闭的遗留 View 数。 */
  closed: number;
  /** 关闭被拒而保留的 View 数（Host 侧仍在，通常因为它是最后一个脏视图）。 */
  blocked: number;
  /** 未能成功回收的**路径**数：项目不可用、请求被拒、网络失败等。 */
  failed: number;
}

/** 一次"刷新项目"在文档层面的结果（UI 只据此拼提示，不据此改状态）。 */
export interface OpenTabsRefreshReport {
  projectId: string | null;
  /** 实际检查过的文档数（有会话、可读磁盘）。 */
  checked: number;
  /** 已安全同步的干净标签数。 */
  updated: number;
  /** 有未保存草稿、但磁盘已变更的文档路径（只提示，**不改标签**）。 */
  dirtyChanged: string[];
  /** 无法检查（磁盘删除 / 权限 / Host 不可用）的文档路径。 */
  failed: string[];
}

export interface OpenNodeOptions {
  /** true：只登记（后台），不激活、不改任何组的显示。 */
  background?: boolean;
  /**
   * true：这是**页面恢复**（刷新/重开后重建标签），允许 Host 回收本页面上一轮
   * 遗留的 View（UX-02C-02-R1.1）。
   *
   * 只有恢复流程会传；普通点击、`refreshCleanTab` 的临时打开一律不传——
   * 它们必须保留当前标签正在使用的 View。
   */
  reclaimPage?: boolean;
  /**
   * 这次打开要落进哪一组（UI-F03-B3）。
   *
   * 缺省 = 调用时的 `focusedGroupId`。给出时必须是一个**可见组**，否则退回焦点组：
   * 往休眠组里打开等于把文档扔进用户看不见的窗格。
   */
  targetGroupId?: string;
}

/** 打开结果：恢复流程需要"成功了没有、是哪个 docId"，普通调用方可以忽略。 */
export type OpenNodeResult =
  | { ok: true; docId: string; reopened: boolean; dirty: boolean }
  | { ok: false; docId: string; errorCode: string | null };

export function tabFromSnapshot(
  docId: string,
  projectId: string | null,
  title: string,
  extension: string,
  mode: ClientMode,
  doc: DocumentSnapshot,
): DocTab {
  return {
    docId,
    projectId,
    path: doc.path,
    title,
    extension,
    buffer: doc.content,
    dirty: doc.dirty,
    mode,
    sessionId: doc.sessionId,
    viewId: doc.viewId,
    baseVersion: doc.baseVersion,
    revision: doc.revision,
    documentState: doc.documentState,
    saving: false,
    lastStatus: null,
    errorCode: null,
  };
}

/**
 * 用户"正在看什么"的快照（G2-R2 / UI-F03-B2 / B3）。
 *
 * 只有项目、**目标组**、该组当前**活动视图实例**三者都没变，才说明用户仍然期望把
 * 新打开的文档设为当前显示；任何一项变了，迟到的响应就只能后台登记。
 *
 * 为什么是实例而不是文档：B3 起同一份文档可以在两个组里各有一格。用 `docId` 判归属，
 * "左右两格看着同一份文档"就会被误判成"用户没动过"，迟到的响应于是能把显示抢回去；
 * `viewInstanceId` 才能分辨"用户换了哪一格"。
 */
interface FocusSnapshot {
  projectId: string | null;
  groupId: string;
  viewInstanceId: string | null;
}

function captureFocus(state: WorkspaceState, groupId: string): FocusSnapshot {
  return {
    projectId: state.activeProjectId,
    groupId,
    viewInstanceId: activeInstanceIdInGroup(state.viewGroups, groupId),
  };
}

function canActivate(focus: FocusSnapshot, state: WorkspaceState): boolean {
  if (state.activeProjectId !== focus.projectId) return false;
  // 组身份不同就是"用户已经切到别的窗格"：迟到响应绝不能把文档塞进新组
  if (state.focusedGroupId !== focus.groupId) return false;
  return activeInstanceIdInGroup(state.viewGroups, state.focusedGroupId) === focus.viewInstanceId;
}

/* ------------------------------------------------------------------ */
/* 打开操作的"世界"（R3 / B 项）                                        */
/* ------------------------------------------------------------------ */

/**
 * 一次打开**发起时**所在的世界。
 *
 * 与 `ViewOwnership` 的区别：那个回答"这份文档还是我发起时那条记录吗"，需要文档记录
 * 已经存在；这里的场景是**首次打开**——记录还不存在，只有工作区身份可比。两把尺子
 * 一起用：先比对世界（决定这次响应还配不配写进当前界面），再看文档归属。
 */
export interface OpenWorld {
  readonly mode: ClientMode;
  readonly workspaceMode: WorkspaceState['workspaceMode'];
  readonly workspaceKey: string | null;
  /** 工作区代次；未注入时为 `null`（此时只剩前三个维度可用）。 */
  readonly epoch: number | null;
}

export type OpenWorldProblem = 'mode-changed' | 'workspace-changed' | 'epoch-changed';

/**
 * 四个维度缺一不可。
 *
 * - `mode`：Live/Demo 之分（`modeRef` 是同步推进的，这里能立刻看到）；
 * - `workspaceMode` + `workspaceKey`：换根、换项目集合；
 * - `epoch`：把上面三者都"变回原值"的往返（Live→Demo→Live、A→B→A）也能识别。
 */
export function openWorldProblem(start: OpenWorld, now: OpenWorld): OpenWorldProblem | null {
  if (start.mode !== now.mode) return 'mode-changed';
  if (start.workspaceMode !== now.workspaceMode) return 'workspace-changed';
  if (start.workspaceKey !== now.workspaceKey) return 'workspace-changed';
  if (start.epoch !== null && now.epoch !== null && start.epoch !== now.epoch) return 'epoch-changed';
  return null;
}

/** 世界变了 → 错误码（供界面提示与测试断言；两种情况都不能往里写状态）。 */
export function openWorldErrorCode(problem: OpenWorldProblem): string {
  return problem === 'mode-changed' ? 'ERR_MODE_CHANGED' : 'ERR_WORKSPACE_CHANGED';
}

/** 单个标签刷新的结果；`skipped` 表示"这次不该动它"（有草稿 / 已在刷新 / 已关闭）。 */
export type TabRefreshOutcome = 'updated' | 'unchanged' | 'skipped' | 'failed';

/**
 * 一段磁盘是否相对标签基线发生变化。
 *
 * 有草稿时必须比 `baseVersion` 而不是 `buffer`：用户一改动，buffer 就与磁盘不同，
 * 拿 buffer 比会把"自己改的"误报成"外部改的"。
 */
function diskChangedAgainst(
  tab: DocTab,
  disk: { content: string; contentVersion: string },
): boolean {
  if (tab.baseVersion) return disk.contentVersion !== tab.baseVersion;
  return disk.content !== tab.buffer;
}

export function createDocumentOpener(deps: OpenDocumentDeps): DocumentOpener {
  /** 同一 (模式, 文档) 的并发打开合并为一次请求：不会各自在服务端造一个 View。 */
  const inFlight = new Map<string, Promise<OpenNodeResult>>();
  /** 正在刷新的文档：连续点击刷新时让位，避免重复建临时 View。 */
  const refreshing = new Set<string>();

  /**
   * 维护任务的串行链（UX-02C-02-R1.2）。
   *
   * 打开与"回收遗留 View"都会改动**这个页面在 Host 里的 View 集合**，两者必须
   * 彼此有序，否则任何一种顺序都会出错：
   * - 打开先、回收后：回收必须等这次打开把标签（含新 viewId）登记完，才能正确
   *   算出"哪些 View 是当前活动"；否则会把刚建好的 View 当遗留物关掉。
   * - 回收先、打开后：打开必须等回收完成，否则它新建的 View 可能落进在途的
   *   回收请求里被关掉。
   */
  let maintenance: Promise<void> = Promise.resolve();
  /**
   * 维护链当前的深度。
   *
   * 只有深度 > 0 时打开才需要等待。**平时一次打开不能多出任何一个 await 跳步**：
   * 调用方常在 `openNode(...)` 之后立刻切模式 / 切项目，打开流程必须在同一个
   * 同步段里先捕获当时的模式（G2-R1 的既有语义）。
   */
  let maintenanceDepth = 0;
  const enqueueMaintenance = <T>(run: () => Promise<T>): Promise<T> => {
    maintenanceDepth += 1;
    const task = maintenance.then(run, run).finally(() => {
      maintenanceDepth -= 1;
    });
    maintenance = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };

  const tabOf = (docId: string): DocTab | undefined =>
    deps.getState().tabs.find((tab) => tab.docId === docId);

  const projectName = (projectId: string | null): string | null => {
    if (!projectId) return null;
    return (
      deps.getState().projects.find((project) => project.projectId === projectId)?.name ?? projectId
    );
  };

  /**
   * 释放一个**不属于任何实例**的 View。
   *
   * 与 B3 的差别（R1）：释放失败不再被悄悄吞掉。关闭被拒绝通常意味着"最后一个
   * 视图且有草稿"——那种情况下确实不能强行关（会毁掉用户内容），但**必须留痕**：
   * `orphanViews` 里那条记录就是下次改名/移动被拦住时的解释。
   */
  async function releaseView(
    client: WeaveSpaceClient,
    sessionId: string | null | undefined,
    viewId: string | null | undefined,
    options?: { keepViewId?: string | null; docId?: string; mode?: ClientMode; reason?: string },
  ): Promise<boolean> {
    if (!sessionId || !viewId) return false;
    if (options?.keepViewId && viewId === options.keepViewId) return false;
    const result = await releaseViewOrRecord(
      client,
      {
        sessionId,
        viewId,
        docId: options?.docId ?? '',
        mode: options?.mode ?? deps.getMode(),
        reason: options?.reason ?? 'release-unowned',
      },
      (orphan: OrphanViewState) => deps.dispatch({ type: 'RECORD_ORPHAN_VIEW', orphan }),
    );
    return result.released;
  }

  /**
   * 已有干净标签被再次点击：允许把磁盘上的新内容同步过来，但**不得**
   * 1) 覆盖请求期间的新编辑；2) 在服务端留下临时 View。
   *
   * 返回结果供"刷新整个项目"聚合提示用；单次点击可以忽略。
   */
  async function refreshCleanTab(docId: string): Promise<TabRefreshOutcome> {
    const tab = tabOf(docId);
    /*
     * "这一份文档现在用哪个 Host View"一律从**实例表**取（R1 / D 项）。
     * 兼容字段 `tab.viewId` 只是它的投影，读它等于允许一个可能已经关闭的 id
     * 继续参与判断。
     */
    const keepViewId = hostViewIdForDoc(deps.getState().viewInstances, docId);
    // 有草稿就不刷新：Core 也不会在 dirty 时刷新，回填只会覆盖输入（既有行为）
    if (!tab || tab.mode !== 'live' || tab.dirty || !tab.sessionId || !keepViewId) return 'skipped';
    // 同一文档已在刷新中：第二次点击直接让位，避免重复建临时 View
    if (refreshing.has(docId)) return 'skipped';
    refreshing.add(docId);

    try {
      const captured = {
        owner: { projectId: tab.projectId, docId, sessionId: tab.sessionId },
        mode: tab.mode,
        /** 世界代次（R3 / B 项）：临时刷新也是一个跨 await 的操作，同样要能识别往返。 */
        epoch: deps.workspaceEpoch?.() ?? null,
        editEpoch: deps.editEpochs.of(docId),
        revision: tab.revision,
        baseVersion: tab.baseVersion,
        buffer: tab.buffer,
        dirty: tab.dirty,
      };

      const client = deps.clientFor('live');
      let outcome;
      try {
        // 用 open 让 Core 重新核对磁盘并（必要时）推进基线；它同时会新建一个 View，
        // 因此下面必须在**所有分支**把它释放掉——标签自己的 viewId 才是被管理的那个。
        outcome = await client.openDocument(tab.path, tab.projectId ?? undefined);
      } catch {
        return 'failed';
      }

      const tempSessionId = outcome.document?.sessionId ?? null;
      const tempViewId = outcome.document?.viewId ?? null;

      try {
        if (outcome.status !== 'APPLIED' || !outcome.document) return 'failed';
        const doc = outcome.document;
        const latest = tabOf(docId);
        const current = {
          owner: {
            projectId: latest?.projectId ?? null,
            docId: latest?.docId ?? '',
            sessionId: latest?.sessionId ?? null,
            exists: Boolean(latest),
          },
          mode: latest?.mode ?? captured.mode,
          editEpoch: deps.editEpochs.of(docId),
          revision: latest?.revision ?? -1,
          baseVersion: latest?.baseVersion ?? null,
          buffer: latest?.buffer ?? '',
          dirty: latest?.dirty ?? false,
        };

        const allowed =
          deps.getMode() === captured.mode &&
          (captured.epoch === null || (deps.workspaceEpoch?.() ?? null) === captured.epoch) &&
          canApplyDiskRefresh({
            captured,
            current,
            incoming: {
              sessionId: doc.sessionId,
              revision: doc.revision,
              baseVersion: doc.baseVersion,
              content: doc.content,
            },
          });

        if (!allowed) {
          // 期间发生了编辑 / 保存 / 关闭 / 切模式：这次读取已过期，宁可丢弃也不回写
          return latest ? 'unchanged' : 'skipped';
        }

        deps.dispatch({
          type: 'TAB_PATCH',
          docId,
          patch: {
            buffer: doc.content,
            baseVersion: doc.baseVersion,
            revision: doc.revision,
            dirty: false,
            documentState: doc.documentState,
          },
        });
        deps.dispatch({ type: 'NOTICE', message: '检测到磁盘变化：已同步最新内容与版本' });
        return 'updated';
      } finally {
        // 临时 View 必须在所有分支释放（成功、失败、标签已关闭都算）
        await releaseView(client, tempSessionId, tempViewId, {
          keepViewId,
          docId,
          mode: 'live',
          reason: 'temp-refresh',
        });
      }
    } finally {
      refreshing.delete(docId);
    }
  }

  /** 单项目刷新结果之上的聚合提示由调用方（Provider）负责，这里只报事实。 */
  async function refreshOpenTabsInternal(projectId: string | null): Promise<OpenTabsRefreshReport> {
    const report: OpenTabsRefreshReport = {
      projectId,
      checked: 0,
      updated: 0,
      dirtyChanged: [],
      failed: [],
    };

    // 快照目标：刷新期间新开 / 关闭的标签不参与本轮（每个 docId 仍在循环内重新校验）
    const targets = deps
      .getState()
      .tabs.filter((tab) => tab.mode === 'live' && tab.projectId === projectId)
      .map((tab) => tab.docId);

    for (const docId of targets) {
      // 用户已切走工作区：剩下的检查都属于上一个工作区，连请求都不该再发
      if (deps.getMode() !== 'live') break;

      const tab = tabOf(docId);
      // 期间被关闭 / 会话没建立：跳过，绝不复活也不凭空造会话
      if (!tab || tab.mode !== 'live' || tab.projectId !== projectId) continue;
      if (!tab.sessionId || !tab.viewId) {
        report.failed.push(tab.path);
        continue;
      }

      report.checked += 1;

      // 先只读检查：无论干净还是有草稿，都不写盘、不动会话
      const capturedBaseVersion = tab.baseVersion;
      let disk: { content: string; contentVersion: string };
      try {
        const outcome = await deps.clientFor('live').readDisk(tab.sessionId, tab.viewId);
        if (outcome.status !== 'APPLIED') {
          report.failed.push(tab.path);
          continue;
        }
        disk = { content: outcome.content, contentVersion: outcome.contentVersion };
      } catch {
        report.failed.push(tab.path);
        continue;
      }

      // 期间用户改了 / 存了 / 关了：这次读取已过期，不再据此决策
      const stillThere = tabOf(docId);
      if (!stillThere || stillThere.sessionId !== tab.sessionId) continue;
      // 读取期间用户保存/重载推进了基线：快照对应的是**保存前**的磁盘，
      // 拿它与新基线比较只会得出一份不存在的"外部修改"（还会白建一个临时 View）
      if ((stillThere.baseVersion ?? null) !== (capturedBaseVersion ?? null)) continue;

      if (!diskChangedAgainst(stillThere, disk)) continue;

      if (stillThere.dirty) {
        // 有草稿：只报告"外部改过"，绝不自动 reload（那会丢掉草稿）
        report.dirtyChanged.push(stillThere.path);
        continue;
      }

      // 干净标签：复用既有安全回填路径（内部还有 canApplyDiskRefresh 二次把关）
      const outcome = await refreshCleanTab(docId);
      if (outcome === 'updated') report.updated += 1;
      else if (outcome === 'failed') report.failed.push(tab.path);
    }

    return report;
  }

  /**
   * 本次打开是否允许回收"本页面上轮遗留的 View"。
   *
   * 两条来源，语义相同（都是"这些 View 已经没有人会关，而我们现在要重建同一个
   * 资源的 View"）：
   * 1. 恢复流程自己重开某个文件 → `reclaimPage` 显式声明；
   * 2. **恢复期间用户接管**，打开了某个尚未恢复的文件 → 该文件本来就在待恢复
   *    列表里，被接管后恢复不会再重开它，所以它的旧 View 同样是孤儿（R1.2）。
   *
   * 只有在"创建新标签"这条路径上才会命中（已有标签走 ACTIVATE / 临时刷新，
   * 那里传的永远是 false）：因此本页面此刻不存在这个 docId 的活动 View，
   * 回收不会误伤自己正在用的 View。
   */
  function shouldReclaim(explicit: boolean, isRestoring: boolean): boolean {
    return explicit || isRestoring;
  }

  async function createTab(
    node: ResourceNodeState,
    docId: string,
    projectId: string | null,
    path: string,
    mode: ClientMode,
    background: boolean,
    /** true 仅表示"这是页面恢复"，允许 Host 回收本页上一轮旧 View。 */
    reclaimPage: boolean,
    /**
     * 这次打开要落进哪一组（B3）。
     *
     * 必须是**调用时**捕获的组，而不是响应回来后的 `focusedGroupId`：用户在请求
     * 期间切了窗格，迟到的响应只能回到发起时那一组，绝不能抢新组的显示。
     * `null` = 纯后台（连组都不进，只作未分组实例登记）。
     */
    targetGroupId: string | null,
  ): Promise<OpenNodeResult> {
    const client = deps.clientFor(mode);
    const before = deps.getState();
    /*
     * 世界快照必须在**同步段**捕获（R3 / B 项）：这是"这次打开属于哪一轮工作区"的
     * 唯一凭据。响应回来时再读就晚了——那时读到的正是我们要判定的新世界。
     */
    const world: OpenWorld = {
      mode,
      workspaceMode: before.workspaceMode,
      workspaceKey: before.workspaceKey,
      epoch: deps.workspaceEpoch?.() ?? null,
    };
    const focus = captureFocus(before, targetGroupId ?? before.focusedGroupId);
    const reclaim = shouldReclaim(reclaimPage, deps.isRestoring?.() === true);
    deps.dispatch({ type: 'NOTICE', message: `正在打开 ${node.name} …` });

    let outcome;
    try {
      // reclaim 只在"页面恢复或接管恢复"时为 true：普通打开不得申请回收旧 View
      outcome = await client.openDocument(
        path,
        projectId ?? undefined,
        reclaim ? { reclaimPrevious: true } : undefined,
      );
    } catch {
      deps.dispatch({ type: 'NOTICE', message: `无法打开 ${node.name}：无法连接本地服务` });
      return { ok: false, docId, errorCode: 'ERR_STORAGE_IO' };
    }

    // 世界已经换了（G2-R1 / R3-B）：这次结果属于上一个工作区，绝不能插进当前工作区。
    // 新建的 View 必须释放，否则会在服务端留下无人管理的会话视图。
    const worldGone = openWorldProblem(world, {
      mode: deps.getMode(),
      workspaceMode: deps.getState().workspaceMode,
      workspaceKey: deps.getState().workspaceKey,
      epoch: deps.workspaceEpoch?.() ?? null,
    });
    if (worldGone !== null) {
      await releaseView(
        client,
        outcome.document?.sessionId ?? null,
        outcome.document?.viewId ?? null,
        { docId, mode, reason: worldGone === 'mode-changed' ? 'mode-changed' : 'workspace-changed' },
      );
      return { ok: false, docId, errorCode: openWorldErrorCode(worldGone) };
    }

    if (outcome.status !== 'APPLIED' || !outcome.document) {
      deps.dispatch({
        type: 'NOTICE',
        message: `无法打开 ${node.name}：${outcome.errorCode ?? '未知错误'}`,
      });
      return { ok: false, docId, errorCode: outcome.errorCode ?? null };
    }

    // 打开期间标签已被别的入口创建：本次响应是**第二个** Host View，不是多余的那个
    const raced = tabOf(docId);
    if (raced) {
      /*
       * 同一份文档向**不同组**并发打开时，两次 open 会各自拿到一个 Host View，而文档
       * 记录只有一条。这里的响应属于"第二格"，必须留下来——否则那一格永远没有自己的
       * Host View（"两个 Pane 指向同一 docId"的经典缺口）。
       *
       * R1 补的第一件事：**响应必须属于这条文档记录**。它在途期间标签可能已经被关掉
       * 又重开（同一 docId、新会话），此时这个 View 是上一个会话的，绑上去就是用一条
       * 已死会话的凭据发请求。判定很直接：会话不一致就释放。
       */
      if ((raced.sessionId ?? null) !== (outcome.document.sessionId ?? null)) {
        await releaseView(client, outcome.document.sessionId, outcome.document.viewId, {
          docId,
          mode,
          reason: 'session-mismatch',
        });
        return { ok: false, docId, errorCode: 'ERR_OWNER_CHANGED' };
      }
      const targetInstance =
        targetGroupId === null
          ? null
          : instanceFor(deps.getState().viewInstances, targetGroupId, docId);
      if (targetGroupId !== null && targetInstance === null) {
        /*
         * 与 `view-instance-actions` 的同名判定同因（R1 复验）：Provider 的 dispatch
         * 是 `useReducer`，状态要等 React 提交才可见。**派发后立刻读**会读到旧状态，
         * 把一次成功的绑定误判成被拒，进而释放掉 Host 里那个真实存在的 View。
         * 因此用纯 reducer 投影取"绑定之后应该是什么样"。
         */
        const registerAction = {
          type: 'REGISTER_VIEW_INSTANCE',
          docId,
          groupId: targetGroupId,
          viewInstanceId: allocateViewInstanceId(deps.getState().viewInstances, targetGroupId, docId),
          hostViewId: outcome.document.viewId,
          activate: !background && canActivate(focus, deps.getState()),
        } as const;
        const projected = workspaceReducer(deps.getState(), registerAction);
        deps.dispatch(registerAction);
        /*
         * 绑定可能被拒（viewId 已被占用或已退役）：那时这一格仍然是 pending，
         * 而 Host 里多出来的 View 没有主人——必须释放，不能假装成功。
         */
        const bound = instanceFor(projected.viewInstances, targetGroupId, docId);
        if (bound === null || bound.hostViewId !== outcome.document.viewId) {
          await releaseView(client, outcome.document.sessionId, outcome.document.viewId, {
            docId,
            mode,
            reason: 'duplicate-bind',
          });
          return { ok: false, docId, errorCode: 'ERR_VIEW_BIND_REJECTED' };
        }
        return { ok: true, docId, reopened: true, dirty: raced.dirty };
      }
      await releaseView(
        client,
        outcome.document.sessionId,
        outcome.document.viewId,
        {
          keepViewId: hostViewIdForDoc(deps.getState().viewInstances, docId),
          docId,
          mode,
          reason: 'duplicate-bind',
        },
      );
      // 后台模式（恢复）不得因此把焦点拉过去
      if (!background) deps.dispatch({ type: 'ACTIVATE_TAB', docId });
      return { ok: true, docId, reopened: true, dirty: raced.dirty };
    }

    const tab = tabFromSnapshot(
      docId,
      projectId,
      node.name,
      node.extension ?? extensionOfPath(node.name),
      mode,
      outcome.document,
    );

    /*
     * 目标组身份在发起时就已捕获。现在登记时才分配空闲实例 ID，
     * 避免落地到一个在等待期间被其它组占用的标识。
     */
    const viewInstanceId = allocateViewInstanceId(deps.getState().viewInstances, targetGroupId, docId);
    /*
     * 用户在这期间换了项目 / 窗格 / 活动实例：只后台登记，绝不改动当前显示
     * （G2-R2）。恢复流程（S11-C）则无条件走后台：它不是用户点击。
     *
     * B3 的差别：后台登记**仍然留下实例记录**（Host 那个 View 必须有人认领），
     * 并按发起时的目标组挂进去——只是不激活，所以它不会显示出来，也不会抢焦点。
     */
    if (!background && targetGroupId !== null && canActivate(focus, deps.getState())) {
      deps.dispatch({
        type: 'OPEN_VIEW_INSTANCE',
        tab,
        groupId: targetGroupId,
        viewInstanceId,
        hostViewId: outcome.document.viewId,
        activate: true,
      });
    } else {
      deps.dispatch({
        type: 'OPEN_VIEW_INSTANCE_BACKGROUND',
        tab,
        groupId: targetGroupId,
        viewInstanceId,
        hostViewId: outcome.document.viewId,
      });
    }
    if (projectId) {
      deps.dispatch({ type: 'SELECT_PROJECT_NODE', projectId, path: docId });
    }
    // 放在打开之后：打开动作会写"已打开"提示，不能让刷新提示被覆盖
    if (outcome.reloaded) {
      deps.dispatch({
        type: 'NOTICE',
        message: '检测到磁盘已被外部修改：已重新载入最新内容与版本',
      });
    }
    return { ok: true, docId, reopened: false, dirty: tab.dirty };
  }

  return {
    async openNode(node, projectId, options) {
      // 回收遗留 View 期间不接受新的打开：否则这次打开新建的 View 可能被
      // 在途的回收请求当成"上轮遗留物"关掉（反向顺序由 enqueueMaintenance 保证）。
      // 没有维护任务时**不 await**：打开必须在同一个同步段里捕获模式与工作区。
      if (maintenanceDepth > 0) await maintenance.catch(() => undefined);
      const background = options?.background === true;
      if (node.kind === 'folder') {
        if (projectId) {
          deps.dispatch({ type: 'TOGGLE_PROJECT_NODE', projectId, path: node.id });
        } else {
          deps.dispatch({ type: 'TOGGLE_NODE', path: node.id });
        }
        return { ok: false, docId: node.id, errorCode: 'ERR_RESOURCE_NOT_FOUND' };
      }

      const targetProject = projectId ?? null;
      if (!isProjectOpenable(deps.getState().projects, targetProject)) {
        deps.dispatch({
          type: 'NOTICE',
          message: `项目${projectName(targetProject) ? ` ${projectName(targetProject)}` : ''}当前不可用：无法打开新的磁盘文件（既有标签与草稿仍保留）`,
        });
        return { ok: false, docId: '', errorCode: 'ERR_PROJECT_UNAVAILABLE' };
      }

      const path = node.path ?? node.id;
      const docId = makeDocId(targetProject, path);
      /*
       * 关闭事务期间不再发起打开：此时 Host 正在释放这份文档的 View，新开出来的
       * 那个没人能认领（事务数完最后一轮就走了）。这里在**任何 await 之前**拒绝。
       */
      if (!background && deps.isDocClosing?.(docId) === true) {
        deps.dispatch({ type: 'NOTICE', message: '该文档正在关闭，请稍候再打开' });
        return { ok: false, docId, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
      }
      /*
       * 模式切换期间不发起打开（R3 / C 项）：切换正在逐格归还 Host View，这时新建的
       * View 会在提交那一刻失去归属（`SET_MODE` 清空实例表），只能变成待清理项。
       * 明确拒绝比"事后释放"更诚实，也不会让调用方以为打开了。
       *
       * R4 / B9：**后台打开（启动恢复）也必须被挡住**。R3 把这条判定写成
       * `!background && ...`，于是恢复流程成了租约的唯一缺口——用户在一次恢复还没
       * 走完时点切模式，剩下的每个后台打开都会在旧工作区里建出一个没人管理的
       * Host View。租约是"这一轮工作区正在被拆掉"的同步事实，与调用者是用户还是
       * 恢复流程无关。
       */
      if (deps.isModeSwitching?.() === true) {
        if (!background) {
          deps.dispatch({ type: 'NOTICE', message: '正在切换工作区模式，请稍候再打开' });
        }
        return { ok: false, docId, errorCode: 'ERR_MODE_SWITCHING' };
      }
      /*
       * 目标组在**这里**（同步段）定下来，之后整个异步流程都只认它。
       *
       * 只接受可见组：往休眠组里打开，用户看不见却以为打开了。缺省 = 当前焦点组。
       */
      const requested = options?.targetGroupId;
      const visible = visibleGroupIds(deps.getState().layoutTree);
      const fallbackGroupId = deps.getState().focusedGroupId ?? visible[0] ?? null;
      /*
       * 三条来源，优先级明确：
       * 1. 显式 `targetGroupId`（且必须是可见组）——多窗格打开与"第二格"用它；
       * 2. **后台**打开且没指定组 → 不分组（`null`）。
       *    恢复流程走这条路：它只是把文件重新打开一遍，用户还没说它显示在哪一格；
       *    直接塞进焦点组会让一屏之外的文档也变成"可见窗格的内容"，并且多建一个
       *    Host View（`applyPanes` 随后还要再收养一次）。
       * 3. 其余（用户点击打开）→ 当前焦点组。
       */
      const targetGroupId =
        requested !== undefined
          ? visible.includes(requested)
            ? requested
            : fallbackGroupId
          : background
            ? null
            : fallbackGroupId;

      if (tabOf(docId)) {
        const existing = tabOf(docId) as DocTab;
        // 后台模式：既有标签不动（不刷新、不激活）——恢复不该打扰已经打开的东西
        if (background) {
          return { ok: true, docId, reopened: true, dirty: existing.dirty };
        }
        /*
         * 文档已经开着，要把它放到**这一组**里。
         *
         * B3 在这里只建实例、`hostViewId` 交给 `claimHostViewId` 去重，结果是"右侧
         * 接管同一份文档"的实例永远 pending：界面看着两份，Host 里只有一个 View。
         * 这正是本轮 A 项要消灭的假成功，因此这里必须真的把这一格绑上。
         */
        const groupId = targetGroupId ?? deps.getState().focusedGroupId;
        const instance = instanceFor(deps.getState().viewInstances, groupId, docId);
        const live = existing.mode === 'live' && Boolean(existing.sessionId);
        const needsBinding = live && (instance === null || instance.hostViewId === null);
        if (needsBinding && deps.openInGroup) {
          /** 绑定请求在途时用户可能切走：先记下"现在看到的是哪一格"。 */
          const focusNow = captureFocus(deps.getState(), groupId);
          const bound = await deps.openInGroup(docId, groupId, {
            /*
             * 资格要在**响应回来那一刻**重新算：请求在途期间用户可能已经把焦点
             * 挪到别处（R2 / A 项）。传一个谓词，而不是发起时的布尔值。
             */
            activateWhen: () => canActivate(focusNow, deps.getState()),
          });
          if (bound.status === 'rejected' || bound.status === 'failed') {
            deps.dispatch({
              type: 'NOTICE',
              message: `无法在另一格打开 ${existing.title}：${bound.errorCode ?? '未知原因'}`,
            });
            return { ok: false, docId, errorCode: bound.errorCode };
          }
          await refreshCleanTab(docId);
          return { ok: true, docId, reopened: true, dirty: tabOf(docId)?.dirty ?? existing.dirty };
        }
        /*
         * 已经绑好（或 demo 不需要 Host View）：只切过去。`REGISTER_VIEW_INSTANCE`
         * 在实例存在时是幂等的，因此这里仍然可以调它来保证"这一组确实引用了它"。
         */
        deps.dispatch({
          type: 'REGISTER_VIEW_INSTANCE',
          docId,
          groupId,
          viewInstanceId: instance?.viewInstanceId ?? allocateViewInstanceId(deps.getState().viewInstances, groupId, docId),
          hostViewId: existing.viewId,
          activate: true,
        });
        await refreshCleanTab(docId);
        return { ok: true, docId, reopened: true, dirty: existing.dirty };
      }

      const mode = deps.getMode();
      /*
       * 单飞键**只到文档**（B3-R1 修正了 B3 的 `::groupId` 版本）。
       *
       * 为什么不能按组分键：Host 的 `openSession` 在"还没有这个资源的会话"时会先
       * `await` 读盘再落会话表，两个**同时**到达的 open 因此会各自建一个会话
       * （实测：同一文件拿到 session-1 / session-2，两份独立缓冲）。那等于在
       * "共享唯一 DocumentSession"这个前提上开了个洞，任何视图分配都救不回来。
       *
       * 串行化之后，"另一个组也要一格"由等待方在首开完成后调用 `openInGroup` 补绑：
       * 那次 open 命中的是**已有会话**，于是必然共享缓冲，只是多一个 View。
       */
      const key = `${mode}::${docId}`;
      const running = inFlight.get(key);
      if (running) {
        // 合并在途请求：等它结束后不再发第二个 open（否则必然多一个 Session）。
        // 等待期间用户可能已经切走，因此激活仍要按焦点快照判断（G2-R2）。
        const waitingFocus = captureFocus(deps.getState(), targetGroupId ?? deps.getState().focusedGroupId);
        /*
         * 等待方也有一条自己的世界快照（R3 / B 项）：它等的是**别人**的请求，
         * 那个请求可能属于上一轮工作区。等完必须重新核对，不能因为"文件已经打开"
         * 就往下写状态。
         */
        const waiterWorld: OpenWorld = {
          mode,
          workspaceMode: deps.getState().workspaceMode,
          workspaceKey: deps.getState().workspaceKey,
          epoch: deps.workspaceEpoch?.() ?? null,
        };
        await running.catch(() => undefined);
        const waiterGone = openWorldProblem(waiterWorld, {
          mode: deps.getMode(),
          workspaceMode: deps.getState().workspaceMode,
          workspaceKey: deps.getState().workspaceKey,
          epoch: deps.workspaceEpoch?.() ?? null,
        });
        if (waiterGone !== null) {
          return { ok: false, docId, errorCode: openWorldErrorCode(waiterGone) };
        }
        const merged = tabOf(docId);
        if (merged && !background) {
          const groupId = targetGroupId ?? deps.getState().focusedGroupId;
          const instance = instanceFor(deps.getState().viewInstances, groupId, docId);
          const live = merged.mode === 'live' && Boolean(merged.sessionId);
          if (live && (instance === null || instance.hostViewId === null) && deps.openInGroup) {
            /*
             * 这一格还没有**自己的** Host View：补绑一个（会话是共享的）。
             * 只有用户仍停在这一组时才顺手激活——否则只绑定，不抢显示。
             */
            const bound = await deps.openInGroup(docId, groupId, {
              activateWhen: () => canActivate(waitingFocus, deps.getState()),
            });
            /*
             * 等待方**不得**忽略补绑的结论（R3 / B 项）：R2 在这里拿到结果就丢掉了，
             * 于是"绑定被拒绝"被报告成"打开成功"，那一格永远停在 pending。
             */
            if (bound.status === 'rejected' || bound.status === 'failed') {
              deps.dispatch({
                type: 'NOTICE',
                message: `无法在另一格打开 ${merged.title}：${bound.errorCode ?? '未知原因'}`,
              });
              return { ok: false, docId, errorCode: bound.errorCode };
            }
            return { ok: true, docId, reopened: true, dirty: merged.dirty };
          }
          if (canActivate(waitingFocus, deps.getState())) {
            deps.dispatch({ type: 'ACTIVATE_TAB', docId });
          }
        }
        return merged
          ? { ok: true, docId, reopened: true, dirty: merged.dirty }
          : { ok: false, docId, errorCode: 'ERR_DOCUMENT_NOT_FOUND' };
      }

      const task = createTab(
        node,
        docId,
        targetProject,
        path,
        mode,
        background,
        options?.reclaimPage === true,
        targetGroupId,
      ).finally(() => {
        if (inFlight.get(key) === task) inFlight.delete(key);
      });
      inFlight.set(key, task);
      return await task;
    },

    noteLocalEdit(docId) {
      deps.editEpochs.bump(docId);
    },

    async refreshOpenTabs(projectId) {
      return await refreshOpenTabsInternal(projectId);
    },

    forget(docId) {
      deps.editEpochs.forget(docId);
    },

    reset() {
      deps.editEpochs.clear();
    },

    pendingOpens() {
      return inFlight.size;
    },

    async reclaimStaleViews(entries) {
      if (entries.length === 0) return { closed: 0, blocked: 0, failed: 0 };
      return await enqueueMaintenance(async () => {
        // 先把在途打开等干净：它们的标签（含新 viewId）必须已经落在状态里，
        // 否则 keep 列表不完整，会把用户刚打开的 View 关掉。
        await Promise.all(
          [...inFlight.values()].map((task) => task.catch(() => undefined)),
        );
        /*
         * keep 列表必须是**全部实例**的 Host View，而不是"每条文档一个"：
         * B3 起同一份文档可以有两格视图，只保留其中一个会让回收把另一格关掉。
         * 文档记录的 `viewId` 也一并保留（它是某个实例的值，写在这里是冗余保险）。
         */
        const state = deps.getState();
        const keep = [
          ...new Set([
            ...Object.values(state.viewInstances)
              .map((instance) => instance.hostViewId)
              .filter((viewId): viewId is string => typeof viewId === 'string' && viewId !== ''),
            ...state.tabs
              .map((tab) => tab.viewId)
              .filter((viewId): viewId is string => typeof viewId === 'string' && viewId !== ''),
          ]),
        ];

        // 按项目分组：Host 的 resourceId 是按 projectId 派生的（Legacy 没有项目）
        const groups = new Map<string | null, string[]>();
        for (const entry of entries) {
          const bucket = groups.get(entry.projectId) ?? [];
          if (!bucket.includes(entry.path)) bucket.push(entry.path);
          groups.set(entry.projectId, bucket);
        }

        const client = deps.clientFor(deps.getMode());
        let closed = 0;
        let blocked = 0;
        let failed = 0;
        /**
         * 逐项目、逐批**顺序**发出：这条链本来就是为了与打开互斥，
         * 并发发包只会把"谁先关"变成不确定的事。
         *
         * 分批（R1.3-02）：Host 单次最多接受 `MAX_RECLAIM_PATHS` 条路径，
         * 超出会被整批 400。这里按同一个常量切分，且**每批都带同一份
         * keep 列表**——保护当前活动 View 与批次无关。
         */
        for (const [projectId, paths] of groups) {
          for (const chunk of chunkReclaimPaths(paths)) {
            try {
              const outcome = await client.reclaimPageViews({
                projectId,
                paths: chunk,
                keepViewIds: keep,
              });
              closed += outcome.closed;
              blocked += outcome.blocked;
              // 200/APPLIED 之外的结论都算"这批没回收掉"：不能当成 0 静默吞掉
              if (outcome.status !== 'APPLIED') failed += chunk.length;
            } catch {
              // 单批异常只影响这一批：后续批次照发，失败规模如实计数
              failed += chunk.length;
            }
          }
        }
        return { closed, blocked, failed };
      });
    },
  };
}

/** 便捷构造：基于 ref 的编辑代次实现（Provider 与测试共用）。 */
export function createEditEpochs(): EditEpochs {
  const epochs = new Map<string, number>();
  return {
    of(docId) {
      return epochs.get(docId) ?? 0;
    },
    bump(docId) {
      const next = (epochs.get(docId) ?? 0) + 1;
      epochs.set(docId, next);
      return next;
    },
    forget(docId) {
      epochs.delete(docId);
    },
    clear() {
      epochs.clear();
    },
  };
}

/** 归属比对的便捷包装：调用方只需要提供"当前标签"。 */
export function isSameTab(
  docId: string,
  captured: { projectId: string | null; sessionId: string | null },
  tab: DocTab | undefined,
): boolean {
  return isResponseOwnerCurrent(
    { projectId: captured.projectId, docId, sessionId: captured.sessionId },
    {
      projectId: tab?.projectId ?? null,
      docId: tab?.docId ?? '',
      sessionId: tab?.sessionId ?? null,
      exists: Boolean(tab),
    },
  );
}
