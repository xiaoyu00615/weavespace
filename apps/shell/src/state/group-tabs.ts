/**
 * 组内标签栏与「已打开文档」的**投影 + 激活编排**（UI-F03-B4-R4-01）：纯 TS，
 * 不依赖 React / DOM。
 *
 * 为什么要单独成模块：`.tsx` 在本仓库不能被 `node:test` 直接 import（没有 JSX
 * 变换），而"标签集合只能来自 `viewInstanceIds`""点一个标签不能改动别的组""迟到的
 * 绑定响应不许抢走用户后选的那一格"恰恰是最容易写错、也最必须被确定性测试钉住的
 * 部分。组件只负责渲染与事件接线，判定与编排都在这里。
 *
 * 三条权威（与 `workspace-view-groups.ts` / `workspace-view-instances.ts` 一致）：
 *
 * 1. **每组的标签来源只有一个**：`ViewGroup.viewInstanceIds → ViewInstance → DocTab`。
 *    绝不再读全局 `state.tabs` 当作"这一组有哪些标签"——那是关闭整份文档与
 *    「已打开文档」列表的输入，不是编辑用标签栏的输入。
 * 2. **活动标签只有一个来源**：`ViewGroup.activeViewInstanceId`。组之间互不影响，
 *    工作区的**逻辑焦点**仍只有 `focusedGroupId` 一个。
 * 3. **激活必须走生产动作**：已绑定实例零请求；pending 实例经 `openInGroup`
 *    真开一个属于这一格的 Host View（单飞 / 归属核验 / 释放留痕都在那边）。
 *
 * 本模块**不**创建第二份标签集合、第二份活动标签状态或第二份文档缓冲：两个投影
 * 函数每次从权威状态现算，返回的全是只读快照。
 */
import { projectLabelOf } from './doc-identity.ts';
import { shouldActivateOnBind } from './group-activation.ts';
import { groupOf, visibleGroupIds, type ViewGroupState } from './workspace-view-groups.ts';
import {
  instanceFor,
  instanceOf,
  instancesOfDoc,
  allocateViewInstanceId,
  type ViewInstances,
} from './workspace-view-instances.ts';
import type { ProjectSummary } from '../client/client-api.ts';
import type { ClientMode, DocTab, WorkspaceAction, WorkspaceState } from './types.ts';

/* ------------------------------------------------------------------ */
/* 投影：组内标签                                                      */
/* ------------------------------------------------------------------ */

/** 组内一个标签的只读投影。**身份是 `viewInstanceId`**（不是 docId）。 */
export interface GroupTabRow {
  readonly viewInstanceId: string;
  readonly docId: string;
  readonly title: string;
  readonly path: string;
  readonly projectId: string | null;
  /** 跨项目同名文件必须可区分（G2-07）；Legacy / Demo 为 `null`。 */
  readonly projectLabel: string | null;
  readonly mode: ClientMode;
  readonly dirty: boolean;
  readonly saving: boolean;
  /** Live 下实例还没绑上 Host View：内容可见，编辑/保存暂时发不出去。 */
  readonly pending: boolean;
  readonly active: boolean;
}

/**
 * 某一组的标签列表。
 *
 * 顺序**严格**来自 `group.viewInstanceIds`（用户打开/移动的先后），不排序、不按
 * 字母、不按文档表顺序——那会让"标签左右换位"这种纯视觉变化变成状态变化。
 *
 * 三条防御式过滤（正常状态下都不会触发，但都只会少显示一个标签，绝不虚构一个）：
 * - 组里引用了不存在的实例：跳过（状态损坏）；
 * - 实例指向的文档记录已经不在：跳过（关闭事务的中间态）；
 * - 同一份文档在本组出现第二次：只显示第一个（不变量是 `(组, 文档)` 唯一，
 *   这里加一道去重，避免同一份文档在同一个标签栏里出现两次、关一个还剩一个）。
 */
export function groupTabRows(
  group: ViewGroupState | undefined,
  instances: ViewInstances,
  tabs: readonly DocTab[],
  projects: readonly ProjectSummary[],
): GroupTabRow[] {
  if (group === undefined) return [];
  const tabByDocId = new Map(tabs.map((tab) => [tab.docId, tab]));
  const seenDocs = new Set<string>();
  const rows: GroupTabRow[] = [];
  for (const viewInstanceId of group.viewInstanceIds) {
    const instance = instanceOf(instances, viewInstanceId);
    if (instance === null) continue;
    const tab = tabByDocId.get(instance.docId);
    if (tab === undefined) continue;
    if (seenDocs.has(instance.docId)) continue;
    seenDocs.add(instance.docId);
    rows.push({
      viewInstanceId,
      docId: tab.docId,
      title: tab.title,
      path: tab.path,
      projectId: tab.projectId,
      projectLabel: projectLabelOf(projects, tab.projectId),
      mode: tab.mode,
      dirty: tab.dirty,
      saving: tab.saving === true,
      pending: tab.mode === 'live' && instance.hostViewId === null,
      active: group.activeViewInstanceId === viewInstanceId,
    });
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* 投影：已打开文档                                                    */
/* ------------------------------------------------------------------ */

/**
 * 「已打开文档」里的一行。
 *
 * 它是**文档管理**列表，不是第二套编辑标签栏：一行 = 一条 `DocTab`（一份文档），
 * 而不是一个视图。`groups` / `dormantGroups` / `hasInstance` 只是"它此刻在哪儿"
 * 的描述，用来让用户看懂"为什么我看不见它"。
 */
export interface OpenedDocRow {
  readonly docId: string;
  readonly title: string;
  readonly path: string;
  readonly projectId: string | null;
  readonly projectLabel: string | null;
  readonly mode: ClientMode;
  readonly dirty: boolean;
  readonly saving: boolean;
  /** 可见窗格里的组（按布局左优先顺序，去重）。 */
  readonly groups: readonly string[];
  /** 休眠组里的组（窗格被收起，但文档、实例与草稿都还在）。 */
  readonly dormantGroups: readonly string[];
  /** 是否还有任何实例（`false` = 只剩记录，PRE 的 `keepRecord` 会留下这种）。 */
  readonly hasInstance: boolean;
}

/** Fast navigation reuses a visible view; a dormant/orphan document needs the existing open action. */
export function quickOpenedDocumentView(
  state: WorkspaceState,
  row: OpenedDocRow,
): string | null {
  const order = row.groups.includes(state.focusedGroupId)
    ? [state.focusedGroupId, ...row.groups.filter((group) => group !== state.focusedGroupId)]
    : row.groups;
  for (const group of order) {
    const existing = instanceFor(state.viewInstances, group, row.docId);
    if (existing) return existing.viewInstanceId;
  }
  return null;
}

/**
 * 全部已打开文档。
 *
 * 直接读 `state.tabs`（文档记录的权威），并**不**删除任何"没有实例"的记录——
 * 那些记录里可能还压着未保存的草稿，删掉就是不可逆的丢数据。顺序按标签记录顺序，
 * 稳定可断言。
 */
export function openedDocuments(state: WorkspaceState): OpenedDocRow[] {
  const visible = new Set(visibleGroupIds(state.layoutTree));
  const order = new Map(visibleGroupIds(state.layoutTree).map((groupId, index) => [groupId, index]));
  return state.tabs.map((tab) => {
    const groups: string[] = [];
    const dormant: string[] = [];
    let count = 0;
    for (const instance of instancesOfDoc(state.viewInstances, tab.docId)) {
      count += 1;
      if (instance.groupId === null) continue;
      if (visible.has(instance.groupId)) {
        if (!groups.includes(instance.groupId)) groups.push(instance.groupId);
      } else if (!dormant.includes(instance.groupId)) {
        dormant.push(instance.groupId);
      }
    }
    groups.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    return {
      docId: tab.docId,
      title: tab.title,
      path: tab.path,
      projectId: tab.projectId,
      projectLabel: projectLabelOf(state.projects, tab.projectId),
      mode: tab.mode,
      dirty: tab.dirty,
      saving: tab.saving === true,
      groups,
      dormantGroups: dormant,
      hasInstance: count > 0,
    };
  });
}

/** 一份文档此刻"在哪儿"的一句话描述（界面文案，不含任何判定）。 */
export function describeOpenedDoc(row: OpenedDocRow): string {
  if (!row.hasInstance) return '没有视图（记录与草稿仍保留）';
  const visible = row.groups.length;
  const dormant = row.dormantGroups.length;
  if (visible === 0 && dormant > 0) return '在收起的窗格中';
  const parts = [`在 ${visible} 个窗格`];
  if (dormant > 0) parts.push(`另有 ${dormant} 个收起窗格`);
  return parts.join(' · ');
}

/* ------------------------------------------------------------------ */
/* 激活编排                                                            */
/* ------------------------------------------------------------------ */

export type ActivateStatus = 'activated' | 'bound' | 'missing' | 'rejected' | 'failed';

export interface ActivateOutcome {
  readonly status: ActivateStatus;
  readonly errorCode: string | null;
}

/** 生产装配：只依赖真正用到的三个能力（测试可传最简实现）。 */
export interface ActivateDeps {
  getState(): WorkspaceState;
  dispatch(action: WorkspaceAction): void;
  /**
   * 生产绑定动作（`wiring.openInGroup` → `createViewInstanceActions.openInGroup`）。
   *
   * 必须原样转发 `activateWhen`：它是"响应回来那一刻还要不要切到这一格"的
   * **唯一**判据，丢了它迟到的响应就会抢走用户后选的那一格。
   */
  openInGroup(
    docId: string,
    groupId: string,
    options?: { activateWhen?: () => boolean },
  ): Promise<{ status: string; hostViewId: string | null; errorCode: string | null }>;
}

function isVisibleGroup(state: WorkspaceState, groupId: string): boolean {
  return visibleGroupIds(state.layoutTree).includes(groupId);
}

/**
 * "这次绑定的响应回来时，这一格还要不要切过去"。
 *
 * 求值时机是**响应回来之后**（闭包），因此请求在途期间用户点了别的标签、收起了
 * 这一格、或者切走了工作区，都不会被一个旧响应顶回前台。判定本身在
 * `group-activation.ts`，这里只把实时状态喂给它。
 */
function activationGate(
  deps: ActivateDeps,
  groupId: string,
  expectedViewInstanceId: string,
): () => boolean {
  return () => {
    const state = deps.getState();
    return shouldActivateOnBind({
      group: state.viewGroups[groupId],
      expectedViewInstanceId,
      visible: isVisibleGroup(state, groupId),
    });
  };
}

function mapBindOutcome(outcome: {
  status: string;
  errorCode: string | null;
}): ActivateOutcome {
  if (outcome.status === 'activated') return { status: 'activated', errorCode: null };
  if (outcome.status === 'created') return { status: 'bound', errorCode: null };
  return {
    status: outcome.status === 'failed' ? 'failed' : 'rejected',
    errorCode: outcome.errorCode,
  };
}

/**
 * 点击组内标签：聚焦这一组 → 激活这一格的实例 → 必要时补绑 Host View。
 *
 * 六条纪律（对应 B 项）：
 * 1. 校验组、实例、文档三者都在（任何一项不在都 fail-closed，不虚构显示）；
 * 2. **先聚焦组**：工作区仍然只有一个逻辑焦点，点标签就是"我在这一格操作"；
 * 3. 只改**本组**的 `activeViewInstanceId`，别的组的活动实例一个都不动；
 * 4. 已绑定实例（或 demo）**零请求**，不重复 open；
 * 5. pending 实例走生产绑定动作（单飞 + 归属核验 + 释放留痕）；
 * 6. 绑定响应迟到时由 `activationGate` 重新判定，不抢后续选择。
 *
 * 休眠组不可激活：它没有 Pane，激活了用户也看不见，下一次打开文档还会落进去。
 */
export async function activateInstanceInGroup(
  deps: ActivateDeps,
  viewInstanceId: string,
): Promise<ActivateOutcome> {
  const state = deps.getState();
  const instance = instanceOf(state.viewInstances, viewInstanceId);
  if (instance === null) return { status: 'missing', errorCode: null };

  const groupId = instance.groupId;
  /* 未分组实例不在任何窗格里显示，谈不上"点它的标签"。 */
  if (groupId === null) return { status: 'rejected', errorCode: 'ERR_INSTANCE_UNGROUPED' };
  if (groupOf(state.viewGroups, groupId) === null) {
    return { status: 'rejected', errorCode: 'ERR_GROUP_NOT_FOUND' };
  }
  if (!isVisibleGroup(state, groupId)) {
    return { status: 'rejected', errorCode: 'ERR_GROUP_NOT_VISIBLE' };
  }
  const tab = state.tabs.find((item) => item.docId === instance.docId);
  if (tab === undefined) return { status: 'rejected', errorCode: 'ERR_DOCUMENT_NOT_FOUND' };

  /* 逻辑焦点先到位：后续所有"这一格"的动作（保存、打开、分屏）都以它为准。 */
  if (state.focusedGroupId !== groupId) deps.dispatch({ type: 'FOCUS_GROUP', groupId });
  /* 组内活动实例：幂等，已经是它时不派发（避免无意义的状态变化与写盘）。 */
  const group = deps.getState().viewGroups[groupId];
  if (group !== undefined && group.activeViewInstanceId !== viewInstanceId) {
    deps.dispatch({ type: 'ACTIVATE_VIEW_INSTANCE', viewInstanceId });
  }

  /*
   * 已绑定 / demo / 没有会话：显示已经正确，**不发任何请求**。
   * 这是"同一个标签点两次只有一次 Host open"的实现点（H04）。
   */
  if (tab.mode !== 'live' || instance.hostViewId !== null) {
    return { status: 'activated', errorCode: null };
  }

  const outcome = await deps.openInGroup(tab.docId, groupId, {
    activateWhen: activationGate(deps, groupId, viewInstanceId),
  });
  return mapBindOutcome(outcome);
}

/**
 * 「已打开文档」里点一份文档：把它放进指定组（缺省是当前聚焦组）。
 *
 * 与点击组内标签的分工：这里处理"这一格还没有它"的情形——实例由生产绑定动作
 * 创建（Live 下同时真开一个属于这一格的 Host View），因此**不需要**任何
 * "先塞一个假实例再补绑"的中间步骤。
 *
 * 组里已经有它时直接走 `activateInstanceInGroup`：同一个入口，同一套判定。
 */
export async function activateDocumentInGroup(
  deps: ActivateDeps,
  docId: string,
  groupId: string,
): Promise<ActivateOutcome> {
  const state = deps.getState();
  const tab = state.tabs.find((item) => item.docId === docId);
  if (tab === undefined) return { status: 'missing', errorCode: 'ERR_DOCUMENT_NOT_FOUND' };
  if (groupOf(state.viewGroups, groupId) === null) {
    return { status: 'rejected', errorCode: 'ERR_GROUP_NOT_FOUND' };
  }
  if (!isVisibleGroup(state, groupId)) {
    return { status: 'rejected', errorCode: 'ERR_GROUP_NOT_VISIBLE' };
  }

  const existing = instanceFor(state.viewInstances, groupId, docId);
  if (existing !== null) return activateInstanceInGroup(deps, existing.viewInstanceId);

  if (state.focusedGroupId !== groupId) deps.dispatch({ type: 'FOCUS_GROUP', groupId });
  /*
   * 期望的实例身份：与 `bindOnce` / reducer 的确定性构造保持一致
   * （会跳过已经搬去其它组的实例标识），这样迟到响应的归属判定能对上号。
   */
  const expected = allocateViewInstanceId(state.viewInstances, groupId, docId);
  const outcome = await deps.openInGroup(docId, groupId, {
    activateWhen: activationGate(deps, groupId, expected),
  });
  return mapBindOutcome(outcome);
}
