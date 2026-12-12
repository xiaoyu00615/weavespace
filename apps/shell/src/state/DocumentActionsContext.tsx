/**
 * 文档操作编排（S9-B / G2）。
 *
 * 职责边界：
 * - UI 组件只调用本 hook 暴露的动作，不直接 fetch、不直接改 Core 状态；
 * - **Core 是会话、revision、baseVersion 与保存结果的权威**：这里只转发并展示，不推断；
 * - demo 模式的"保存"返回 `DEMO`，明确不是真实写入；
 * - live 模式的编辑经串行队列提交（见 client/edit-queue.ts），保存前先 flush；
 * - 关闭未保存的 live 会话直接拒绝（暂无安全 discard 契约，不虚构成功）。
 *
 * 多项目（G2）：
 * - 文档 id 由 `makeDocId(projectId, path)` 生成，A/a.md 与 B/a.md 是不同文档；
 * - 队列 / 保存锁 / 草稿备份键全部按该 id 索引，项目之间互不影响；
 * - 每个异步动作在发起时**固定捕获** `{ projectId, docId, sessionId }`，
 *   响应回来先比对归属，过期回填一律丢弃（G2-10）；
 * - 项目切换只改"当前项目"，不清标签、不清队列、不丢草稿。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { createSideDockController, type SideDockController } from '../layout/side-dock-controller';
import { createSideDockLayoutStore } from '../layout/side-dock-persistence';
import {
  createDemoClient,
  createLiveClient,
  type RemoveBlockerCode,
  type RemovalPrecheckOutcome,
  type WeaveSpaceClient,
  type CreateEntryOutcome,
  type CreateEntryKindDto,
  type StructureChangeOutcome,
  type VisibilityOutcome,
  type TrashActionOutcome,
  type TrashListOutcome,
  type TrashOpQueryOutcome,
  type TrashSendGate,
  type MetadataOutcome,
  type MetadataSendGate,
  type ResourceMetadataExpectation,
  type ResourceMetadataPatch,
  type WorkspaceMode,
} from '../client/client-api';
import { createEditQueue, type EditQueue } from '../client/edit-queue';
import { backupDraftBeforeReload } from '../client/draft-backup';
import { runSaveFlow } from '../client/save-flow';
import { DEMO_CONTENTS, DEMO_NODES } from '../data/demo-project';
import { installBeforeUnloadGuard, needsLeaveGuard } from './beforeunload-guard';
import { draftBackupKey, editResponsePatch } from './doc-identity';
import { createDocumentOpener, createEditEpochs, type DocumentOpener } from './open-document';
import { createDocArbiter, type ViewUseLease } from './doc-arbiter.ts';
import { dispatchEdit } from './edit-dispatch.ts';
import { admitsEditSource, hostViewForEditSource, type EditSource } from './edit-source.ts';
import { closeDocumentInTransaction, settleEditsBeforeClose } from './doc-operations.ts';
import { createDocumentQueues, settleClosedDocument, syncDraftForSave } from './doc-queues.ts';
import { closeViewInOrder, type CloseViewGates } from './close-view.ts';
import { saveBeforeClose } from './close-save-confirm.ts';
import {
  activateDocumentInGroup,
  activateInstanceInGroup,
  type ActivateDeps,
} from './group-tabs.ts';
import { switchModeInTransaction } from './mode-switch.ts';
import { docLifecycleOf, viewLifecycleReport } from './view-lifecycle.ts';
import { createWorkspaceWiring } from './workspace-wiring.ts';
import {
  createViewInstanceActions,
  type CloseDocOutcome,
  type ViewInstanceActions,
} from './view-instance-actions';
import {
  createWorkspaceAutosave,
  createWorkspaceStore,
  serializeWorkspaceForWrite,
  type Autosave,
} from './workspace-persistence';
import { createLoadEpoch, loadProjectResources, loadWorkspace } from './workspace-load';
import { emptyLevels, ROOT_LEVEL } from '../components/tree-model.ts';
import { parentDirOfEntry } from '../../../../packages/storage/entry-name.ts';
import { createTreeLevelLoader, createTreeOwnershipGuard, type TreeLoadIdentity } from './tree-load.ts';
import {
  createAddProjectFlow,
  createProjectAdder,
  createResyncRunner,
  createSupportProbe,
  type AddProjectHandle,
  type AddProjectPort,
  type ResyncOutcome,
  type ResyncTakeoverGuard,
} from './add-project.ts';
import { performProjectRename, type ProjectRenameResult } from './project-rename.ts';
import { refreshProject } from './refresh-project';
import {
  createRemoveProjectAction,
  defaultNewOpId,
  localRemovalBlockers,
  type RemoveUiResult,
} from './remove-project.ts';
import {
  createWorkspaceIdentitySync,
  createWorkspaceKeyApplier,
  createWorkspaceKeyRevision,
  settleIdentitySync,
  type IdentitySyncOutcome,
} from './workspace-identity-sync.ts';
import { createWorkspaceRestorer, type RestoreReport, type WorkspaceRestorer } from './workspace-restore';
import { createWorkspaceWriteGate } from './workspace-write-gate';
import { writeMarksIfAllowed } from './unsaved-mark-writer';
import { readPointer } from './unsaved-marks';
import { captureMarkReceipt, consumeConfirmedMark } from './unsaved-mark-consumption';
import { createWriteNoticeCoordinator } from './autosave-notice';
import {
  aliveForWrite,
  createMarkRuntimePort,
  createNoticeGate,
} from './unsaved-mark-runtime';
import { createVerifiedProjectsMachine } from './verified-projects.ts';
import {
  createVerifiedProjectsCoordinator,
  createWorkspaceVerificationBridge,
  type BusinessTicket,
  type ModeSwitchLoad,
  type OwnershipOrigin,
} from './verified-projects-coordinator.ts';
import {
  connectVerifiedProjectsSync,
  connectionCancelled,
  shouldResyncAfterTakeover,
  openModeSwitchStage,
  scheduleAfterConnect,
  scheduleBootRestore,
  shouldInvalidateAfterRename,
} from './verified-projects-sync.ts';
import { metadataSessionKeyOf, type MetadataTargetState } from './metadata-session.ts';
import type { StructureIntent } from './structure-intent.ts';
import { structureWorldProblem, type StructureWorld } from './structure-ownership.ts';
import {
  applyStructureChangeWithOwnership,
  applyCopyChangeWithOwnership,
  checkStructureLocationsWithOwnership,
  refreshStructureSourceParent as refreshStructureSourceParentWithOwnership,
  refreshStructureTargetParent as refreshStructureTargetParentWithOwnership,
  staleStructureNotice,
  type StructureApplyResult,
  type StructureCheckOutcome,
  type StructureRefreshHost,
} from './structure-refresh.ts';
import { useWorkspace, useWorkspaceSubscription } from './WorkspaceContext';
import { visibleGroupIds } from './workspace-view-groups';
import { allocateViewInstanceId, instanceFor, instanceOf, instancesOfDoc } from './workspace-view-instances';
import { applyGroupTabMove, type GroupTabMove } from './group-tab-move';
import type { OpenedOrderScope } from './opened-document-order.ts';
import { shouldActivateOnBind } from './group-activation';
import type { ClientMode, DocTab, ResourceNodeState, WorkspaceState } from './types';

export interface DocumentActions {
  /** Host visual layout controller; no document or plugin authority is exposed. */
  sideDock: SideDockController;
  openedOrderScope(): OpenedOrderScope | null;
  /**
   * 打开（或复用）会话节点。Multi 必须给 projectId。
   *
   * `options.targetGroupId`（B3）：显式指定落进哪一组；缺省是当前焦点组。
   * 只接受可见组（休眠组拿不到）。
   */
  openNode(
    node: ResourceNodeState,
    projectId?: string | null,
    options?: { targetGroupId?: string },
  ): Promise<void>;
  /**
   * 让一份**已经打开**的文档在指定窗格里真正显示出来（UI-F03-B4-R3 / D 项）。
   *
   * 与 `openNode` 的分工：`openNode` 是"从文件树打开一个资源"，这里是"把现有的
   * 文档搬到另一格 / 给新分出来的格子补上它自己的 Host View"。
   *
   * 三件事必须同时成立：
   * 1. 状态层的实例由 reducer 建好（pending 也算），界面因此能立刻显示内容；
   * 2. Live 下这一格必须**真的**去 Host 开一个属于它的 View（`openInGroup`，
   *    带单飞、归属核验与释放留痕）——只登记 pending 就是"界面看着两份、
   *    Host 里只有一个 View"的那种假成功；
   * 3. 已经绑定、demo 模式、或者目标组此刻不可见（休眠组）时**零请求**：
   *    绑定不是唯一目的，不乱开 View 才是底线。
   */
  bindDocToGroup(docId: string, groupId: string): Promise<void>;
  /** 提交一次编辑：本地即时生效，live 模式下按序同步到 Core。 */
  editDoc(docId: string, text: string, source?: EditSource): void;
  /** 保存：demo 只清标记；live 先 flush 编辑再条件保存。 */
  saveTab(docId: string, source?: EditSource): Promise<void>;
  /** 关闭标签：live 下未保存则拒绝，并关闭服务端视图。 */
  closeTab(docId: string): Promise<void>;
  /**
   * 关闭**一个视图组里的那份文档**（UI-F03-B4-R2）。
   *
   * 与 `closeTab` 的分工：
   * - 还有别的格子显示同一份文档 → 只关这一格的 Host View（`closeInstance`）；
   * - 这是**最后一个**格子 → 改走整份关闭的草稿保护（先确认编辑队列同步成功、
   *   Host 的脏拒绝照旧、被输入打断时保留可恢复实例），不会因为"看起来只是关一格"
   *   就把草稿丢掉。
   *
   * R4-01 起这是**组内标签关闭按钮**的生产入口（每个 `GroupTabStrip` 的 ×）：
   * 整份文档的关闭仍然只在「已打开文档」列表里（`closeTab`），两个入口刻意分开。
   */
  closeView(viewInstanceId: string): Promise<{ status: string; errorCode: string | null }>;
  /**
   * 激活**某一个视图组里的某个实例**（组内标签点击，UI-F03-B4-R4-01 / B 项）。
   *
   * 与 `bindDocToGroup` 的分工：那个负责"把文档放进某一格"，这个负责"这一格
   * 现在显示它的哪个标签"。三条纪律：
   * - 只改**本组**的 `activeViewInstanceId`，别的组的活动实例一个都不动；
   * - 已绑定实例（或 demo）**零请求**，点两次不会开两个 Host View；
   * - pending 实例走生产绑定动作，迟到响应由 `activationGate` 重新判定，
   *   不会抢走用户后选的那一格。
   */
  activateView(viewInstanceId: string): Promise<{ status: string; errorCode: string | null }>;
  /** 标签拖拽，只提交布局内的实例位置；不重新打开或关闭 Host View。 */
  moveGroupTab(move: GroupTabMove): boolean;
  /**
   * 把一份**已经打开**的文档放进当前聚焦组（「已打开文档」入口 / 重新激活）。
   *
   * 用于休眠组里的文档、以及当前没有任何实例的记录（PRE 的 `keepRecord` 会留下
   * 这类记录，里面可能还有未保存的草稿）。实例由生产绑定动作创建，Live 下真的
   * 为这一格开一个 Host View——不伪造、不复用别的格的视图。
   */
  activateDocument(docId: string): Promise<{ status: string; errorCode: string | null }>;
  /** 切换 demo/live；有未保存修改时拒绝。 */
  switchMode(mode: ClientMode): Promise<void>;
  /**
   * 重新拉取资源：Multi 只刷新指定项目，Legacy 刷新单项目树。
   *
   * S11-UX-01A：除文件树外，还要检查**该项目**下已打开文档的磁盘变化——
   * 干净标签安全同步内容和版本基线；有草稿的只提示存在外部修改，绝不动草稿、
   * 绝不自动 reload。刷新不改变活动文档、焦点窗格与分屏结构。
   */
  reloadResources(projectId?: string): Promise<void>;
  /** 切换"当前项目"：只改焦点，不动标签 / 队列 / 草稿。 */
  switchProject(projectId: string): Promise<void>;
  /**
   * UX-02B-TREE：按需加载**一层**目录。
   *
   * `projectId=null` 表示 Legacy 单根；`dir=''` 表示项目根层。
   * `append=true` 用该层当前的 `nextCursor` 继续加载下一页；
   * 已加载条目不会被清空，其它层与其它项目不受影响。
   */
  loadTreeLevel(projectId: string | null, dir: string, append: boolean): Promise<void>;
  /** 只读查看磁盘当前内容（冲突恢复第一步）。 */
  fetchDiskVersion(docId: string): Promise<
    { ok: true; content: string; contentVersion: string } | { ok: false; errorCode: string | null; message?: string }
  >;
  /**
   * 启动恢复（S11-C）：幂等，重复调用不会再发一次请求。
   * 没有本地记录时直接返回 null，不改变现有的 demo 启动行为。
   */
  restoreWorkspace(): Promise<RestoreReport | null>;
  /** 把当前草稿复制到剪贴板（尽力而为，失败返回 false）。 */
  copyDraft(docId: string): Promise<boolean>;
  /**
   * 用磁盘内容覆盖会话（冲突恢复）。**必须由用户明确确认**后才调用；
   * 调用前会把草稿备份到本标签页并在可能时复制到剪贴板。
   */
  reloadFromDisk(docId: string): Promise<boolean>;
  /**
   * 添加项目的编排句柄（UX-02B-04A）。
   *
   * 披露模态只是个知情披露：`flow.open()` 零请求；只有 `confirm()` 才走
   * T1（令牌）→ T2（一次性意图）→ T3（Host 进程内选择器）。浏览器永远不提供路径。
   */
  addProject: AddProjectHandle;
  /**
   * 修改项目的**显示名称**（UX-02B-04A / UX-02C-05-R1.2）。
   *
   * 只改名称：`projectId`、磁盘目录名、文件树、标签与草稿都不变，`workspaceKey` 也不变
   * （名称不是路径）。以 Host 返回的项目摘要为权威；失败时界面保持原名。
   *
   * 归属编排在 `project-rename.ts::performProjectRename`（纯 TS、可确定性测试）：
   * 发请求前捕获加载代次 / 工作区摘要 / 项目行身份，返回后先核验"这一行还属不属于
   * 当前界面"，再决定要不要派发 `PROJECT_RENAMED`。返回值把 **Host 的实际结果** 与
   * **界面是否回填** 分开表达：Host 已应用而界面已切换时，不能把它伪装成失败。
   */
  renameProject(projectId: string, name: string): Promise<ProjectRenameResult>;
  /**
   * 只读移除前置检查（UX-02B-04B）：用于打开确认框时展示阻断原因。
   *
   * **不是**放行凭据：`removeProject` 执行时 Host 会在屏障内按自身状态重新检查。
   */
  removalPrecheck(projectId: string): Promise<RemovalPrecheckOutcome>;
  /**
   * 移除项目（只解除 WeaveSpace 的注册与授权，**绝不删除磁盘文件**）。
   *
   * 只有 Host 明确撤销（或按 opId 命中持久证据）时才从列表移除；结果不确定时
   * 只做"查询 + 只读刷新列表 + 提示人工核对"，**不自动重试**。
   */
  removeProject(projectId: string): Promise<RemoveUiResult>;
  /**
   * 该项目在 Shell 侧的本地阻断（R2-02）：还有标签 / 未保存 / 保存中 / 结果未知时
   * 确认框只显示原因，不提供确认按钮。**不替代** Host 门禁。
   */
  localRemovalBlockers(projectId: string): RemoveBlockerCode[];

  /* ---- UX-02C-01：真实创建 ---- */

  /**
   * 创建空文件 / 空目录：只把 `(projectId, 相对父目录, 单段名称)` 交给 Host。
   * 菜单与工具栏共用的提交编排在 `state/create-entry.ts`，这里不做第二次判定。
   */
  createEntry(
    projectId: string,
    parentDir: string,
    name: string,
    kind: CreateEntryKindDto,
  ): Promise<CreateEntryOutcome>;
  /**
   * 只使**目标项目的目标目录层**失效并重新加载（不递归、不碰其他项目）。
   * `options.expand` 用于"目标文件夹原本折叠"：用树里真实存在的节点 id 幂等展开，
   * 绝不凭空声明分页尚未加载到的节点已经可见。
   */
  refreshTreeLevel(
    projectId: string | null,
    dir: string,
    options?: { expand?: boolean },
  ): Promise<void>;

  /* ---- UX-02C-02：真实改名 / 移动 ---- */

  /**
   * 同一目录内改名；目标目录由 Host 派生。
   * `sourceAnchor` 是打开改名输入行时捕获的身份预期（UX-02C-02-R2），必填：
   * 没有它就不该发出任何真实磁盘操作。
   */
  renameEntry(
    projectId: string,
    sourcePath: string,
    name: string,
    sourceAnchor: string,
  ): Promise<StructureChangeOutcome>;
  /** 同一授权项目内移动（同样必须带源身份预期）。 */
  moveEntry(
    projectId: string,
    sourcePath: string,
    targetParentDir: string,
    name: string,
    sourceAnchor: string,
    targetAnchor: string,
  ): Promise<StructureChangeOutcome>;
  /**
   * 此刻的"世界"票据（UX-02C-02-R2.1）：模式 + 工作区模式 + 工作区摘要 + 加载代次。
   *
   * Shell 在打开改名输入行 / 移动对话框时冻结它，提交时随意图一起核验。
   * 不含当前活动项目：同一工作区内切焦点不该让真实结构变更失效。
   */
  structureWorld(): StructureWorld;
  copyEntry(projectId: string, sourcePath: string, targetParentDir: string, name: string, sourceAnchor: string, targetAnchor: string): Promise<StructureChangeOutcome>;
  applyCopyChange(outcome: Extract<StructureChangeOutcome, { status: 'APPLIED' }>, intent: StructureIntent): Promise<StructureApplyResult>;
  /**
   * Host 明确 APPLIED 之后才调用：清理旧路径层/展开/选择，刷新源父层与目标父层，
   * 并尽可能展开目标位置。失败或 UNKNOWN 时**不得**调用（不许乐观改名字）。
   *
   * 第二个参数是发起这次提交时冻结的意图：每次副作用前都会重新核验归属
   * （R2.1 / B03）。跨世界时返回 `'stale'`，一个 dispatch 都不发。
   */
  applyStructureChange(
    outcome: Extract<StructureChangeOutcome, { status: 'APPLIED' }>,
    intent: StructureIntent,
  ): Promise<StructureApplyResult>;
  /**
   * UNKNOWN 时恰好一次的只读核对：只刷新源父层与目标父层，不重发、不改草稿。
   *
   * 返回的是**这次核对本身**的结论（applied / partial / stale / failed），
   * 不是结构变更的结论（R2.2-PATCH / P02）。
   */
  checkStructureLocations(
    projectId: string,
    sourceParentDir: string,
    targetParentDir: string,
    intent: StructureIntent,
  ): Promise<StructureCheckOutcome>;
  /**
   * 拒绝之后重取源父层（R2 的 `onRejected` 落地）。
   *
   * 只有 `ERR_ENTRY_SOURCE_CHANGED` / `ERR_RESOURCE_NOT_FOUND` 才代表
   * "这一层关于源对象的缓存已过期"；其余拒绝不动层表。同样按意图核验归属。
   */
  refreshStructureSourceParent(
    projectId: string,
    sourcePath: string,
    intent: StructureIntent,
  ): Promise<StructureCheckOutcome>;
  /**
   * 目标身份变化后重取**目标目录所属父层**（UX-02C-02-R2.2 / F02）。
   *
   * `ERR_ENTRY_TARGET_CHANGED` 是磁盘事实：那一行的锚已经过期。只显示错误、
   * 留着过期锚，用户永远无法重新确认目标。归属同样按意图的世界票据核验。
   */
  refreshStructureTargetParent(
    projectId: string,
    targetParentDir: string,
    intent: StructureIntent,
  ): Promise<StructureCheckOutcome>;

  /* ---- UX-02C-03-P1：工作台隐藏 / 取消隐藏 ---- */

  /**
   * 从文件树隐藏一个相对路径。
   *
   * 只改工作台可见性：**不碰磁盘、不关标签、不动草稿**。
   * Demo / Legacy / 静态 Multi 明确 501，不会在演示树里"假装消失一行"。
   */
  hideEntry(projectId: string, path: string): Promise<VisibilityOutcome>;
  /** 取消隐藏（幂等；目标文件已不存在时同样能清掉记录）。 */
  unhideEntry(projectId: string, path: string): Promise<VisibilityOutcome>;
  /**
   * Host 明确 APPLIED（或结果未知需要核对）之后调用：
   * 只作废并重取**该路径的父层**，其它层/项目/标签/草稿一概不动。
   */
  applyVisibilityChange(projectId: string, path: string): Promise<void>;
  /* ---- UX-02C-04：资源标注名 / 标签 / 行颜色 ---- */

  /**
   * 增量设置一个资源的展示元数据。
   *
   * 只提交用户改过的字段（见 `patchOfDraft`）：不传的字段由 Host 保持原值。
   * Demo / Legacy / 静态 Multi 明确 501 —— 那里没有工作区配置可写。
   *
   * `expect` 是**打开对话框那一刻**的资源锚：Host 与它自己核验的身份比对不上就
   * 拒绝写入（目标对象已被替换）。它只作前置条件，不是身份，也不是授权。
   *
   * `gate` 必须原样转给传输层（R1-H1-01）：它是"取完令牌、真正 fetch 之前"的最后一次
   * 归属判定；在这里提前调用一次再传下去，等于把窗口又放回来了。
   */
  setResourceMetadata(
    projectId: string,
    path: string,
    patch: ResourceMetadataPatch,
    expect: ResourceMetadataExpectation | undefined,
    gate: MetadataSendGate,
  ): Promise<MetadataOutcome>;
  /**
   * 清除元数据记录。
   *
   * `scope` 缺省 `object`：只清**当前对象**那条；`stale` 是显式的失效清理
   * （只删身份对不上的历史记录）。两者绝不互相代劳——清除当前对象时顺手删掉
   * 同路径别的对象的历史记录，是不可逆的破坏。
   *
   * `gate` 与设置同一条纪律：删除同样必须压在 POST 边界上判一次。
   */
  clearResourceMetadata(
    projectId: string,
    path: string,
    expect: ResourceMetadataExpectation | undefined,
    scope: 'object' | 'stale' | undefined,
    gate: MetadataSendGate,
  ): Promise<MetadataOutcome>;
  /**
   * 当前工作区身份键（模式 + 工作区模式 + 工作区摘要 + 加载代次）。
   *
   * 标注编辑会话在打开时记下它，提交前后各比一次：工作区换了，这次编辑就不再
   * 属于当前界面，既不提交也不刷新。
   */
  metadataIdentityKey(): string;
  /**
   * 某一项目里某一行**此刻**在层表里的状态（是否还在、资源锚是什么）。
   *
   * 只读层表，不读盘、不发请求：它回答的是"界面认为这一行是谁"，权威身份
   * 始终由 Host 自己核验。
   */
  metadataTargetState(projectId: string, path: string): MetadataTargetState;
  /**
   * 标注保存后只重取**该路径所在的那一层**：元数据是行级展示，
   * 不递归、不过滤、不影响其它层/项目/标签与草稿。
   */
  applyMetadataChange(projectId: string, path: string): Promise<void>;

  /**
   * 切换"显示隐藏项"。
   *
   * 会作废所有项目的层表并重新拉取当前项目的根层——已加载的层里没有隐藏条目，
   * 不重取就会出现"点了开关却什么都没变"。
   */
  setShowHidden(value: boolean): Promise<void>;

  /* ---- UX-02C-03-P2-02：回收区 ---- */

  /**
   * 读取某个项目的回收记录（只读）。
   *
   * Demo / Legacy / 静态 Multi 一律明确"不支持"：那里没有磁盘，也没有回收记录，
   * 假装返回空列表会让用户以为"文件真的已经不在了"。
   */
  listTrash(projectId: string): Promise<TrashListOutcome>;
  /** 移入回收区：只有 `opId` 由调用方持有，其余身份全部由 Host 判定。 */
  trashEntry(projectId: string, path: string, opId: string): Promise<TrashActionOutcome>;
  /** 恢复到原始路径：不提供目标参数（Host 记录即权威）。 */
  /**
   * `gate` 是发送前的最终裁决（R1-01），**必填**（R1-H1）：
   * 由回收区编排层给出，在会话令牌到手、请求发出之前同步执行一次；
   * 返回不允许时一个请求都不会发出去。
   */
  restoreTrash(projectId: string, opId: string, gate: TrashSendGate): Promise<TrashActionOutcome>;
  /** 按 `opId` 做一次只读核对（UNKNOWN 后唯一允许的后续动作）。 */
  queryTrashOp(projectId: string, opId: string): Promise<TrashOpQueryOutcome>;
}

const DocumentActionsContext = createContext<DocumentActions | null>(null);

/** Demo / Legacy / 静态 Multi 明确不提供真实结构变更，不制造"点了会假成功"的入口。 */
function unsupportedStructure(): StructureChangeOutcome {
  return {
    status: 'REJECTED',
    errorCode: 'ERR_COMMAND_UNSUPPORTED',
    message: '当前模式不提供真实改名或移动',
    httpStatus: 501,
  };
}

/** Demo / Legacy / 静态 Multi 明确不提供工作台隐藏，不制造"点了会假成功"的入口。 */
function unsupportedVisibility(message: string): VisibilityOutcome {
  return { status: 'REJECTED', errorCode: 'ERR_COMMAND_UNSUPPORTED', message, httpStatus: 501 };
}

/** 演示/单根模式没有工作区配置：标注明确不支持，不制造"保存成功"的假象。 */
function unsupportedMetadata(message: string): MetadataOutcome {
  return {
    status: 'REJECTED',
    errorCode: 'ERR_COMMAND_UNSUPPORTED',
    message,
    httpStatus: 501,
  };
}

/** 冲突重载前的草稿备份前缀：只写 sessionStorage，不落任何用户目录。 */
const DRAFT_BACKUP_PREFIX = 'ws:draft-backup:';

function backupDraftLocally(projectId: string | null, path: string, content: string): boolean {
  try {
    window.sessionStorage.setItem(`${DRAFT_BACKUP_PREFIX}${draftBackupKey(projectId, path)}`, content);
    return true;
  } catch {
    return false;
  }
}

/** 尽力复制到剪贴板；无权限/无 API 时返回 false（由调用方提示用户手动复制）。 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * localStorage 的**安全包装**（S11-C）。
 *
 * 隐私模式/策略禁用时访问 `localStorage` 本身就会抛异常，因此在构造阶段就吞掉，
 * 交给 `createWorkspaceStore` 统一降级：存储不可用只是不持久化，编辑与保存照常。
 */
function safeLocalStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** 关闭被拒时给用户看的短文案（错误码仍是权威，这里只做解释）。 */
function closeErrorText(errorCode: string | null): string {
  switch (errorCode) {
    case 'ERR_EDIT_QUEUE_PENDING':
      return '编辑尚未同步到 Core';
    case 'ERR_EDIT_UNSYNCED':
      return '编辑队列同步的不是当前草稿';
    case 'ERR_MODE_SWITCHING':
      return '正在切换工作区模式';
    case 'ERR_SAVE_IN_PROGRESS':
      return '正在保存中';
    case 'ERR_EDITED_DURING_CLOSE':
      return '关闭期间又有新的输入';
    case 'ERR_DOC_RECORD_KEPT':
      return '文档记录仍被引用';
    case 'ERR_VIEW_STILL_BOUND':
      return '仍有视图未释放';
    case 'ERR_EDIT_IN_FLIGHT':
      return '该视图上还有未完成的编辑请求';
    case 'ERR_VIEW_RELEASED':
      return '可用的视图已被释放';
    case 'ERR_DOC_REOPENED':
      return '文档已被重新打开';
    case 'ERR_DRAFT_UNSAVED':
      return '存在未保存的修改（请先保存）';
    default:
      return errorCode ?? '存在未保存修改';
  }
}

export function DocumentActionsProvider({ children }: { children: ReactNode }) {
  const { state, dispatch, getState } = useWorkspace();

  const demoClient = useMemo(() => createDemoClient(DEMO_NODES, DEMO_CONTENTS), []);
  const liveClient = useMemo(() => createLiveClient(), []);
  /**
   * 取客户端必须按**目标模式**，不能读 `state.mode` 的当前值：
   * 切换模式的同一次回调里 state 还是旧值，用旧客户端会把演示数据当成 live 资源。
   */
  const clientFor = (mode: ClientMode): WeaveSpaceClient =>
    mode === 'live' ? liveClient : demoClient;

  /**
   * **同步可见的状态读取**（R3 / D 项）。
   *
   * R2 在这里自己维护一份镜像，问题是"另一个入口"（组件直接 `useWorkspace().dispatch`）
   * 绕过了镜像：那之后读 `stateRef.current` 就是上一次渲染的快照。现在权威在
   * `WorkspaceProvider` 的同步提交入口里，这里只是它的**只读视图**——`dispatch` 返回
   * 的那一刻起，`stateRef.current` 已经是新状态。
   *
   * 用 getter 而不是快照，是为了让"已经拿到的 stateRef 引用"永远不会变成过期副本。
   */
  const stateRef = useMemo(
    () => ({
      get current(): WorkspaceState {
        return getState();
      },
    }),
    [getState],
  );

  /**
   * "显示隐藏项"的同步镜像（UX-02C-03-P1）。
   *
   * 与 `modeRef` 同理：`setShowHidden` 里 dispatch 之后 state 仍是旧值，而紧接着
   * 就要重新拉取层表。如果请求在这里读到旧的 `showHidden`，用户会看到
   * "点了开关却没变化"（要等下一次意外重取才生效）。因此这里在**调用点**同步推进。
   */
  const showHiddenRef = useRef(state.showHidden);
  showHiddenRef.current = state.showHidden;

  /**
   * 模式的同步镜像：`switchMode` 里 dispatch 之后 state 仍然是旧值，
   * 而在途的 HTTP 响应可能在那之后立刻返回——必须有一个同步可读的模式。
   */
  const modeRef = useRef<ClientMode>(state.mode);
  modeRef.current = state.mode;

  /** 本地编辑代次（G2-R1）：用于判断"磁盘读取期间用户是否又改了内容"。 */
  const edits = useRef(createEditEpochs());

  /**
   * 工作区加载代次（S11-C-R2）。
   *
   * 恢复连接和手动切模式都会各占一代；用户一旦切走，上一代的所有在途响应立即作废。
   * 不能只比较 `modeRef`：切到 Demo 再切回 Live 之后模式又变回 `live`，迟到结果会
   * 被误认成本代结果重新写进界面。
   */
  const loadEpoch = useRef(createLoadEpoch());

  /**
   * 逐层目录加载的编排器（UX-02B-TREE-R1）。
   *
   * 真正实现在 `tree-load.ts`（纯 TS、可确定性测试）：每次请求固定捕获
   * 工作区身份 / 加载代次 / 项目 / 目录 / 该层请求代次，迟到响应一律不回填。
   * 这里只注入宿主依赖，不复制任何编排逻辑。
   */
  const treeLoader = useRef(
    createTreeLevelLoader(
      {
        identity: (): TreeLoadIdentity => ({
          mode: stateRef.current.mode,
          syncMode: modeRef.current,
          workspaceKey: stateRef.current.workspaceKey,
          epoch: loadEpoch.current.current(),
          activeProjectId: stateRef.current.activeProjectId,
        }),
        levels: (projectKey: string) => stateRef.current.treeByProject[projectKey] ?? emptyLevels(),
        /**
         * `includeHidden` 在**请求时**读取当前开关（UX-02C-03-P1）。
         *
         * 这样"显示隐藏项"不需要改 `tree-load.ts` 的票据语义：它只是同一层的
         * 另一份视图，代次/单飞/快照一致性全部沿用原机制。
         */
        listTree: (request) =>
          clientFor('live').listTree(request.projectId, request.dir, request.cursor, undefined, request.snapshot, {
            includeHidden: showHiddenRef.current,
          }),
        dispatch,
      },
      /**
       * R2-01：显式创建**同一个**归属守卫，供逐层加载器与工作区加载链共用。
       * loader 不传第二个参数时会自建一个，那样根层刷新就拿不到同一份代次。
       */
      createTreeOwnershipGuard(
        (): TreeLoadIdentity => ({
          mode: stateRef.current.mode,
          syncMode: modeRef.current,
          workspaceKey: stateRef.current.workspaceKey,
          epoch: loadEpoch.current.current(),
          activeProjectId: stateRef.current.activeProjectId,
        }),
      ),
    ),
  );

  /**
   * 此刻的世界票据（R2.1 / B01）：`structureWorld()` 与结果落地共用同一份读法。
   *
   * 与 `metadataIdentityKey()` 同一组维度，但保留结构化字段：意图里要能分别核验
   * "模式换了"和"代次换了"，给用户的文案也不同。
   */
  const currentStructureWorld = useCallback(
    (): StructureWorld => ({
      mode: stateRef.current.mode,
      workspaceMode: stateRef.current.workspaceMode,
      workspaceKey: stateRef.current.workspaceKey,
      epoch: loadEpoch.current.current(),
    }),
    [],
  );

  /**
   * 结构变更结果落地的宿主（R2.1 / B03）。
   *
   * 全部读**实时值**：`applyStructureChange` 内部有多段 await，闭包里的 state
   * 在任何一段之后都可能过期。展开与作废层表都走与手工刷新同一条通道
   * （`treeLoader`），因此迟到的旧路径响应仍会被层代次挡住。
   */
  const structureRefreshHost = useCallback(
    (): StructureRefreshHost => ({
      world: currentStructureWorld,
      levels: (projectId) => stateRef.current.treeByProject[projectId] ?? emptyLevels(),
      invalidateLevel: (projectId, dir) => treeLoader.current.invalidateLevel(projectId, dir),
      markStructureChanged: (projectId, sourcePath, targetPath) =>
        dispatch({ type: 'TREE_STRUCTURE_CHANGED', projectId, sourcePath, targetPath }),
      expandFolder: (projectId, path) =>
        dispatch({ type: 'EXPAND_PROJECT_NODE', projectId, path }),
      /**
       * 真实加载结果原样交回（R2.2-PATCH / P02）。
       *
       * 旧写法 `await treeLoader.load(...)` 把 `TreeLoadOutcome` 就地丢了：
       * 编排层因此无法区分"加载成功"与"failed / rejected / skipped-inflight"。
       */
      load: (projectId, dir) => treeLoader.current.load(projectId, dir, false),
      notice: (message) => dispatch({ type: 'NOTICE', message }),
    }),
    [dispatch],
  );

  /**
   * 写入门禁（S11-C-R1）。
   *
   * 恢复期间 `WorkspaceState` 是"残缺"的：阶段 C 一个一个后台登记标签，
   * 每登记一个都会触发一次状态变化。若此时允许自动保存，就会用"刚恢复了 2 个"
   * 的状态覆盖"上次离开时有 8 个"的记录。门禁在恢复的第一个 await 之前合上，
   * 恢复到达终态才放开；调大节流延迟只是缩小窗口，不是修复。
   */
  const gate = useMemo(() => createWorkspaceWriteGate(), []);
  const sideDockWake = useRef<(() => void) | null>(null);

  /**
   * 身份修订号（UX-02B-05-E）。
   *
   * "最后一次落定的身份"计数器：添加项目、只读 resync、移除后的身份同步，任一处
   * 写定摘要都 +1。移除时发起的那条健康检查据此自检——只要期间别处确认过新身份，
   * 它反映的就是**已被取代的结构**，返回什么都只能丢弃（否则会把 `keyBC` 改回
   * `keyB`，或把已确认的摘要重新置空）。
   */
  const keyRevision = useMemo(() => createWorkspaceKeyRevision(), []);

  /**
   * 可信成员集合状态机（TASK-3E-4）：**整个 Provider 生命周期只装配一次**。
   *
   * 它每次都读**实时**归属（`stateRef` / `loadEpoch` / `keyRevision` / `gate`），
   * 而不是渲染时的快照——`dispatch` 返回的那一刻 `stateRef.current` 已经是新状态，
   * 而 `state` 变量还停在上一拍。用渲染快照会让"刚添加的项目"在核验时被判成
   * `membership-mismatch`（成员集合不一致），表现为"添加完成后标记永远不写"。
   *
   * 不新建全局单例：实例只活在这个 Provider 的 memo 作用域里，卸载即随之失效。
   */
  const verifiedMachine = useMemo(
    () =>
      createVerifiedProjectsMachine({
        ownership: () => {
          const current = stateRef.current;
          return {
            mode: current.mode,
            workspaceMode: current.workspaceMode,
            workspaceKey: current.workspaceKey,
            loadEpoch: loadEpoch.current.current(),
            identityRevision: keyRevision.current(),
            identityPending: gate.identityPending(),
            projectIds: current.projects.map((project) => project.projectId),
          };
        },
      }),
    [gate, keyRevision],
  );

  /**
   * 核验编排（TASK-3E-4）：业务操作归属 → 状态机票据 → 单次真实快照。
   *
   * 快照请求、排程都由 Provider 注入：编排器自己不碰网络、不碰存储、不碰 React。
   */
  const verification = useMemo(
    () =>
      createVerifiedProjectsCoordinator({
        machine: verifiedMachine,
        ownership: () => {
          const current = stateRef.current;
          return {
            mode: current.mode,
            workspaceMode: current.workspaceMode,
            workspaceKey: current.workspaceKey,
            epoch: loadEpoch.current.current(),
            identityPending: gate.identityPending(),
          };
        },
        // 只有 Live 有该端点；Demo 的快照请求永远不会被发出（编排层先按模式挡掉）
        snapshot: () => liveClient.workspaceSnapshot(),
        schedule: () => { autosaveRef.current?.schedule(); sideDockWake.current?.(); },
      }),
    [gate, liveClient, verifiedMachine],
  );

  /**
   * 五条业务链的失效 / 核验策略（TASK-3E-4 / R1）。
   *
   * 规则本身在 `verified-projects-coordinator.ts`（纯 TS、可确定性测试）；
   * 这里只把业务模块的窄回调转发给它，Provider 里**不**写任何判定。
   *
   * 票据纪律（DR02）：`begin*` 的返回值必须由**那一次业务调用**自己拿着，
   * 并原样交给 `after*(ticket, report)`。Provider 不保存任何"当前票据"。
   */
  const verificationBridge = useMemo(
    () => createWorkspaceVerificationBridge(verification),
    [verification],
  );

  /**
   * 归属事件的**同步**失效适配（TASK-3E-4-R2 / F01 / F02）。
   *
   * 为什么必须挂在**提交点**上：可信成员证据绑定的是"某个摘要 + 某个代次 + 某个成员
   * 集合"。这些维度任何一项真的变了，旧证据（以及**在途的核验票据**）就不该继续躺着。
   * 但 React 的 effect 只能观察渲染之后的状态，批处理会把 `A→B→A` 这样的连续提交
   * 折叠成一次渲染——中间那一拍从未被看到，于是 ABA 完全不可见（基线探针 P1）。
   *
   * 因此这里订阅 `SyncStore` 的同步提交：`connectVerifiedProjectsSync` 比较**真实提交
   * 前后**的四个归属维度（模式 / 同步模式 / 摘要 / 严格成员 id 集合），变了就作废
   * （含在途票据），没变就只惰性复核。规则只有一份实现（`verified-projects-sync.ts`），
   * 与 Suite 137 用的是同一个函数。
   *
   * effect 只负责**安装与释放**订阅，不参与观察；也不新增任何与 `WorkspaceState`
   * 竞争的状态源——比较用的就是提交前后的两份权威状态。
   */
  const subscribeWorkspace = useWorkspaceSubscription();
  useEffect(
    () => connectVerifiedProjectsSync(subscribeWorkspace, verificationBridge),
    [subscribeWorkspace, verificationBridge],
  );

  /**
   * `autosave` 在 `restorer` 之后构造（它要读恢复流程的结转列表），
   * 而 `restorer` 的终态回调又要请求一次提交，因此用一个 ref 打通这两个方向。
   */
  const autosaveRef = useRef<Autosave | null>(null);

  /**
   * 「摘要落地」的唯一入口：添加项目、只读重新读取都走这里（R2E E-01 / 05-E）。
   *
   * 规则抽在 `createWorkspaceKeyApplier`（纯 TS，与测试共用同一条实现）：
   * - 先推进身份修订号 → 在途的旧探测一律作废（添加 / resync 也能让它们失效，
   *   不必依赖 `loadEpoch` 是否推进）；
   * - 有效摘要 → 放开写入并重新排程；`null` / 形状非法 → 继续待同步，绝不伪造；
   * - 归属由调用方保证：添加流程与 resync 都在**代次仍属当前工作区**时才调用。
   */
  const keyApplier = useMemo(
    () =>
      createWorkspaceKeyApplier({
        revision: keyRevision,
        gate,
        setKey: (workspaceKey) => dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey }),
        schedule: () => { autosaveRef.current?.schedule(); sideDockWake.current?.(); },
        // 从"待同步"回到确定身份时补一句：否则状态栏会一直挂着上一条
        // "工作区身份待同步"，与事实相反
        onIdentityRecovered: () =>
          dispatch({ type: 'NOTICE', message: '工作区身份已同步，自动保存已恢复' }),
      }),
    [dispatch, gate, keyRevision],
  );

  const applyWorkspaceKey = useCallback(
    (workspaceKey: string | null): void => {
      keyApplier.apply(workspaceKey);
    },
    [keyApplier],
  );

  /**
   * 「添加项目」的编排句柄（UX-02B-04A / R1）。
   *
   * 组装都在这里，编排逻辑全在 `add-project.ts`（纯 TS、可确定性测试）：
   * - 端口只映射 5 个窄方法，注入后测试不必实现整个客户端；
   * - `identity()` 读的是**实时**状态，编排层会在每次 await 之后比对，迟到结果丢弃；
   * - `loadRoot` 复用逐层加载器，因此新项目根层与用户手动展开走的是同一条链路；
   * - 能力探测用 `createSupportProbe`：挂载 / 模式变化 / 工作区变化时问一次，
   *   同一身份下并发调用只发一个请求。**点击入口本身不探测**（R1-02）。
   */
  const addProject = useMemo<AddProjectHandle>(() => {
    const port: AddProjectPort = {
      bootstrap: () => liveClient.bootstrapPick(),
      startPick: (input) => liveClient.startPick(input),
      queryPick: (input) => liveClient.queryPick(input),
      listProjects: () => liveClient.listProjects(),
      workspaceKey: async () => (await liveClient.workspaceIdentity()).workspaceKey,
    };
    const adder = createProjectAdder<BusinessTicket>({
      port,
      identity: () => ({
        mode: stateRef.current.mode,
        workspaceKey: stateRef.current.workspaceKey,
        epoch: loadEpoch.current.current(),
      }),
      onProjects: (projects) => dispatch({ type: 'SET_PROJECTS', projects }),
      // 摘要落地同时收放写入门禁（R2E E-01）：移除最后一个项目后再添加，靠这条恢复自动保存
      onWorkspaceKey: applyWorkspaceKey,
      /**
       * 真实根层结果是"能不能算同步完整"的唯一依据（DR05）：
       * `rejected` / `failed` / `changed` / `stale` 都不是"根层已落到界面"。
       */
      loadRoot: (projectId) => treeLoader.current.load(projectId, '', false),
      /**
       * 真实可能改变成员集合的请求（`startPick`）之前：领业务票据 + 作废旧证据。
       * 披露模态的打开 / 取消、能力探测都不走这里——它们不产生成员变更。
       *
       * 票据由这次 `add()` 调用自己持有（DR02），Provider 不留任何槽位。
       */
      beforeMutate: () => verificationBridge.beginAdd(),
      /**
       * 收敛后按 §8.3 矩阵决定是否核验：
       * - `applied` 且三个同步事实全部成立 → 核验；
       * - `cancelled` / 明确零变更 `rejected` → 一次核验恢复活性（不是重试添加）；
       * - `registered-unsynced` / `unknown` / `stale` / `failed` / `unsupported` → 不核验，
       *   且 `unknown` / 同步不完整会把本代次标成"未收敛"（§6.1）。
       */
      afterMutate: (ticket, report) => void verificationBridge.afterAdd(ticket, report),
    });
    const probe = createSupportProbe({
      mode: () => stateRef.current.mode,
      workspaceKey: () => stateRef.current.workspaceKey,
      fetchSupport: async () => (await liveClient.registrationSupport()).support,
    });
    const flow = createAddProjectFlow({
      adder,
      // 未探测（或身份已变）时按"未知"处理：界面会给出说明，绝不假装可用
      support: () => probe.support() ?? 'unknown',
    });

    /**
     * 只读重新同步的纯编排（R2-01）。见 `add-project.ts`。
     *
     * 复用 `loadEpoch` 作为归属机制：Demo/Live 切换、Host 重连、工作区替换都会让它 +1，
     * 旧 resync 立即作废。调度权与状态写入都在 `dispatch` 与 `treeLoader`（其自身也带
     * 代次守卫）手里，这里只把"读到的数据"交给它们。
     */
    const resyncRunner = createResyncRunner<BusinessTicket>({
      port,
      identity: () => ({
        mode: stateRef.current.mode,
        workspaceKey: stateRef.current.workspaceKey,
        epoch: loadEpoch.current.current(),
      }),
      isCurrent: (epoch) => loadEpoch.current.isCurrent(epoch),
      onProjects: (projects) => dispatch({ type: 'SET_PROJECTS', projects }),
      // 只读重新读取也会刷新摘要：同样要能结束"待同步"（E-01）
      onWorkspaceKey: applyWorkspaceKey,
      // 返回真实结果：resync 据此判断根层是否真的落到了界面（要求 8），
      // 不把 rejected / failed / changed / stale 当成"已成功加载"
      loadRoot: (pid) => treeLoader.current.load(pid, '', false),
      /** 开始实际重新读取之前：领这张 resync **自己的**票据 + 旧证据失效（§10）。 */
      beforeResync: () => verificationBridge.beginResync(),
      /**
       * `ok:true` **不等于**可以建立证据：摘要读取失败会被吞掉（§10 明确要求）。
       * 只有列表、根层、摘要三件事都真的成功，才核验一次。
       *
       * 两条并发 resync 各持各的票据（DR02）：先完成的那个不会消费后完成那个的票据。
       */
      afterResync: (ticket, report) => void verificationBridge.afterResync(ticket, report),
      missingRoots: (projects) =>
        projects
          .filter((project) => project.status === 'READY')
          .filter((project) => {
            const levels = stateRef.current.treeByProject[project.projectId];
            // 根层从未加载（层表里根本没有根层分片）：这类项目需要补齐，否则界面
            // 会把它显示成"空的"而非"还没展开"。已加载 / 失败 / 出错的分片都不重读。
            return !levels || levels[ROOT_LEVEL] === undefined;
          })
          .map((project) => project.projectId),
    });

    return {
      flow,
      probe: () => probe.probe(),
      support: () => probe.support(),
      subscribeSupport: (listener) => probe.subscribe(listener),
      invalidateSupport: () => probe.invalidate(),
      /**
       * 只读核对（R1-03 / R2-01）：重新读取项目列表、补齐缺失根层、刷新工作区摘要。
       * 不重发 pick、不弹窗口、不改授权 —— 用户不必重新选择同一个文件夹。
       *
       * 编排逻辑在 `add-project.ts` 的 `createResyncRunner`（纯 TS、可确定性测试）：
       * 捕获加载代次、每次 await 后核对、过期结果不回填；缺失根层自动补齐（避免被
       * 误显示成空目录）。这里只注入宿主依赖，不复制任何归属判定。
       */
      resync: (projectId?: string, takeover?: ResyncTakeoverGuard): Promise<ResyncOutcome> => resyncRunner(projectId, takeover),
    };
  }, [applyWorkspaceKey, dispatch, liveClient, verificationBridge]);

  /**
   * 打开流程的编排器（G2-R1）：真实实现放在 `open-document.ts`，
   * 这里只注入宿主依赖，便于在 Node 里用真实 Host + reducer 验证时序。
   *
   * `restorerRef` 用来打通"opener 需要知道恢复是否在进行"这个反向依赖：
   * restorer 的构造依赖 opener，两者不能互相直接引用（会形成循环 memo）。
   * 通过 ref 读当前实例既避免 TDZ，也保证读到的是**实时**状态而不是快照。
   */
  /**
   * 视图实例动作（UI-F03-B3）。
   *
   * "关闭一格 / 关闭整份文档 / 为第二格真开一个 Host View"都在纯 TS 模块里，
   * 因此可以被 `node:test` 直接驱动（`.tsx` 不能）。这里只做装配。
   */
  /**
   * 文档操作仲裁（R2）：关闭事务、保存锁、模式代次。
   *
   * 必须在 `instanceActions` **之前**创建并共享：关闭的"已经开始"要同时对
   * 编辑、保存、绑定、切模式可见，否则窗口期里总有一条路径能挤进来。
   */
  const arbiter = useMemo(() => createDocArbiter(), []);

  const instanceActions = useMemo<ViewInstanceActions>(
    () =>
      createViewInstanceActions({
        getState: () => stateRef.current,
        getMode: () => modeRef.current,
        dispatch,
        clientFor,
        editEpochs: edits.current,
        arbiter,
      }),
    [arbiter, dispatch, demoClient, liveClient],
  );

  /**
   * 生产装配（R2 / A 项）：`openInGroup` 与 `openViewInGroup` 的转发逻辑放在
   * `workspace-wiring.ts`（纯 TS，可测），Provider 只引用它。
   *
   * R1 的缺陷是这里内联只转发了两个参数，把 `isCurrent` / `activateWhen` 静默丢掉了：
   * 夹具传了、生产没传，单测于是完全看不到。
   */
  const wiring = useMemo(() => createWorkspaceWiring({ instanceActions }), [instanceActions]);


  const restorerRef = useRef<WorkspaceRestorer | null>(null);
  const opener = useMemo<DocumentOpener>(    () =>
      createDocumentOpener({
        getState: () => stateRef.current,
        getMode: () => modeRef.current,
        dispatch,
        clientFor,
        editEpochs: edits.current,
        /**
         * 恢复窗口（R1.2）：这个窗口内的打开可以回收"本页面上轮遗留的 View"。
         * 用 `restorer.isRestoring()` 而不是"当前标签是否存在"——接管打开的时刻
         * 恰好是"用户已经接管、恢复尚未收手"，此时那个文件的旧 View 已经没人关了。
         */
        isRestoring: () => restorerRef.current?.isRestoring() === true,
        isDocClosing: (docId) => arbiter.isDocClosing(docId),
        isModeSwitching: () => arbiter.isModeSwitching(),
        /*
         * 工作区代次（R3 / B 项）：`loadEpoch` 在切模式、重连、重新加载时推进，
         * 是"这一轮工作区"唯一可靠的序号——`mode` 与 `workspaceKey` 都可能回到原值。
         */
        workspaceEpoch: () => loadEpoch.current.current(),
        /*
         * "文档已经开着、但要放到另一格"必须真的为那一格建 Host View（B3-R1）。
         * 动作层负责单飞、归属核验与释放留痕，编排层只转发。
         */
        openInGroup: (docId, groupId, options) => wiring.openInGroup(docId, groupId, options),
      }),
    [arbiter, dispatch, demoClient, liveClient, instanceActions, wiring],
  );

  /**
   * 工作区持久化（S11-C）。
   *
   * 存储、恢复、节流写入都在纯 TS 模块里，这里只负责装配：
   * - `store`：localStorage 的安全包装（不可用就整体降级）；
   * - `connectLive`：连接 Host 并加载项目/资源，同时拿到工作区摘要；
   * - `restorer`：分阶段恢复，标签一律后台登记；
   * - `autosave`：界面变化合并写入，离开页面前同步 flush。
   */
  /**
   * 存储实例（TASK-3C）：**整个 Provider 生命周期只构造一次**，
   * V1 快照 store 与未保存标记 writer 共用同一个 `Storage`。
   */
  const storage = useMemo(() => safeLocalStorage(), []);
  const store = useMemo(() => createWorkspaceStore(storage), [storage]);
  // Only this host adapter sees the verified workspace authority. Layout code receives
  // an ephemeral scope ticket, never a project path or a permission token.
  const sideDock = useMemo(() => createSideDockController({
    store: createSideDockLayoutStore({
      storage,
      scope: () => {
        const current = getState();
        if (!gate.allowsWrite() || current.mode !== 'live' || current.workspaceMode !== 'multi') return null;
        const verified = verificationBridge.verifiedForWrite();
        if (!verified || verified.workspaceKey !== current.workspaceKey) return null;
        return {workspaceKey: verified.workspaceKey, epoch:loadEpoch.current.current(), identityRevision:keyRevision.current()};
      },
      legacyCollapsed: key => store.read(key)?.ui.auxCollapsed,
    }),
    identity: () => {
      const current = getState();
      return JSON.stringify([current.mode,current.workspaceMode,current.workspaceKey,
        loadEpoch.current.current(),keyRevision.current(),current.projects.map(p=>p.projectId).sort()]);
    },
    collapsed: () => getState().auxCollapsed,
    restoreCollapsed: collapsed => dispatch({type:'RESTORE_SIDE_DOCK_COLLAPSED',collapsed}),
    resetUnverifiedCollapse: () => getState().mode === 'live' && getState().workspaceMode === 'multi',
    onUnavailable: () => queueMicrotask(() => {
      // Storage failure must not claim success or dispatch reentrantly inside a commit observer.
      if (sideDockWake.current) dispatch({type:'NOTICE',message:'右侧布局未能保存，本次调整仅在当前页面生效'});
    }),
  }), [dispatch,gate,getState,keyRevision,storage,store,verificationBridge]);
  useEffect(() => {
    let alive = true, queued = false;
    const wake = () => {
      if (!alive || queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (alive) sideDock.refresh();
      });
    };
    sideDockWake.current = wake;
    const unsubscribe = subscribeWorkspace((_previous,_current,action) => {
      sideDock.observeCommit(action);
      wake();
    });
    wake();
    return () => {
      alive = false;
      if (sideDockWake.current === wake) sideDockWake.current = null;
      unsubscribe();
      sideDock.invalidate();
    };
  }, [sideDock,subscribeWorkspace]);

  /**
   * 项目移除之后的工作区摘要同步（UX-02B-04B-R1-03）。
   *
   * 只写摘要（`SET_WORKSPACE_KEY`），不清标签、不动树：摘要变化不该让用户
   * 正在编辑的内容消失。旧摘要的本地记录会被清掉——它代表的是"上一个项目集合"，
   * 留着只会被下次启动误认领。
   */
  const identitySync = useMemo(
    () =>
      createWorkspaceIdentitySync({
        port: { workspaceIdentity: () => liveClient.workspaceIdentity() },
        currentKey: () => stateRef.current.workspaceKey,
        isCurrent: (value) => loadEpoch.current.isCurrent(value),
        // 与添加 / 只读 resync 共用同一个修订号：任一处的写入都能让在途探测失效
        revision: keyRevision,
        onWorkspaceKey: (workspaceKey) => dispatch({ type: 'SET_WORKSPACE_KEY', workspaceKey }),
        onDropRecord: (workspaceKey) => store.clear(workspaceKey),
      }),
    [dispatch, keyRevision, liveClient, store],
  );

  /**
   * 摘要同步 + 写入门禁联动（R2-01）。
   *
   * 门禁的"身份"那一轴在 `onRemoved` 里**同步**合上（先于 `PROJECT_REMOVED` 派发），
   * 这里负责在拿到新摘要后放开；进入待同步时保持合上，让自动保存彻底停下来，
   * 而不是写一条挂在旧摘要上的记录。
   */
  const syncIdentity = useCallback(
    async (epoch: number): Promise<IdentitySyncOutcome> => {
      const outcome = await identitySync.refresh(epoch);
      // 规则与测试共用同一个纯函数（workspace-identity-sync.settleIdentitySync）
      const settled = settleIdentitySync(gate, outcome);
      /**
       * 新摘要没落定（`pending`）→ 身份窗口重新合上：旧证据立刻作废，
       * 不等下一次写入才发现（DR06 §9.1 / §9.2）。
       */
      if (settled === 'held') verificationBridge.reconcileIdentity();
      if (settled === 'released') { autosaveRef.current?.schedule(); sideDockWake.current?.(); }
      return outcome;
    },
    [gate, identitySync, verificationBridge],
  );

  /**
   * 移除动作的编排器（R2-03）：**稳定作用域**下只装配一次。
   *
   * 之前每次 `actions.removeProject(...)` 都新建一个 `createProjectRemover`，
   * 它内部的 `inflight` 表随即被丢掉——单飞形同虚设，双击就是两次 remove。
   * 这里把实例提到 Provider 级；所有可变依赖都通过 ref 读取，因此这个 memo
   * 在整个会话里不会重建。
   */
  const removeAction = useMemo(
    () =>
      createRemoveProjectAction<BusinessTicket>({
        port: {
          removalPrecheck: (pid) => liveClient.removalPrecheck(pid),
          removeProject: (pid, opId) => liveClient.removeProject(pid, opId),
          queryRemovalOp: (opId) => liveClient.queryRemovalOp(opId),
          listProjects: () => liveClient.listProjects(),
        },
        newOpId: defaultNewOpId,
        identity: () => ({ mode: stateRef.current.mode, epoch: loadEpoch.current.current() }),
        isCurrent: (value) => loadEpoch.current.isCurrent(value),
        // 本地危险状态：Host 重启后 activeViews 归零，Shell 仍可能握着未保存 buffer
        localBlockers: (pid) => localRemovalBlockers(stateRef.current.tabs, pid),
        onRemoved: (pid) => {
          /**
           * R2-01 的关键顺序：**先**同步合上旧身份下的写入资格，**再**派发
           * `PROJECT_REMOVED`。派发之后状态里已经是新项目集合，而新摘要还要走一次
           * 异步健康检查；这之间的任意一次 400ms 自动保存或 pagehide flush，
           * 都会把新列表写到旧摘要下面。
           */
          gate.holdIdentity();
          /**
           * 身份窗口**刚合上**就同步复核一次证据（DR06 §9.2）：此刻 `verifiedForWrite()`
           * 会按实时 `identityPending` 当场作废。不能留到"下一次写入再发现"，
           * 否则 `pending: true → false` 这种 ABA 会让旧证据看起来又有效了。
           */
          verificationBridge.reconcileIdentity();
          // 先作废该项目所有在途层请求（推高 projectGeneration，迟到响应一律 stale），
          // 再从列表移除并清空层表缓存——两道防线共同阻止旧行复活。
          treeLoader.current.invalidateProject(pid);
          dispatch({ type: 'PROJECT_REMOVED', projectId: pid });
        },
        onProjects: (projects) => dispatch({ type: 'SET_PROJECTS', projects }),
        /**
         * 真实 remove 请求发出**之前**（本地阻断 / Demo 等零提交路径不会走到这里）：
         * 领这次事务**自己的**业务票据 + 作废旧证据（§9.1）。
         */
        beforeRemove: (pid) => verificationBridge.beginRemove(pid),
        /**
         * 收敛后按 §9.2 / §9.3 决定是否核验：
         * - `removed` 且身份同步已落定 → 核验（Host 说剩什么就是什么）；
         * - `failed` / `unsupported`（明确零变更）→ 一次核验恢复活性；
         * - `unknown`（结果不可确认）→ **不核验**，并把本代次标成"未收敛"（§6.1）；
         * - `blocked` 不会进到这里（请求没发，票据也没领）。
         */
        afterRemove: (ticket, report) => void verificationBridge.afterRemove(ticket, report),
        syncIdentity,
        notify: (message) => dispatch({ type: 'NOTICE', message }),
      }),
    [dispatch, gate, liveClient, syncIdentity, verificationBridge],
  );

  /**
   * 一次连接的**正文**（不含代次推进与证据失效）。
   *
   * 单独拆出来的理由：正文有 6 个提前返回（取消 / 连不上 / 加载被取消 …），
   * 而"结算业务票据"必须**无条件**发生——漏一次就让业务计数永久 +1，之后所有
   * 核验都会被判成"还有操作在途"而静默跳过。把结算放在调用点的 `finally` 语义里，
   * 比在每个 return 前面补一行可靠。
   *
   * `cancelled()` 由调用方注入（恢复流程自带的取消条件 + 本代代次），
   * 正文在**每次 await 之后**自检：用户已经切走时，这里绝不能把界面切进 live。
   */
  const connectOnce = useCallback(
    async (
      cancelled: () => boolean,
      /**
       * 本次连接**发出时**的生命周期代数（R3-03）。
       *
       * 连接正文里有多个 await，期间 Provider 可能被卸载（StrictMode 的模拟卸载也算）。
       * 回来之后要排一次布局保存：那次排程会放开身份门禁并写盘，因此必须确认
       * "我还是这个实例"，否则旧实例会替新实例开门（基线探针 P6）。
       */
      runLifecycle: number,
      onMultiProjectsCommitted: (key: string | null) => void,
    ): Promise<{ workspaceKey: string | null; workspaceMode: WorkspaceMode } | null> => {
      // 先探测 Host：连不上就**不要**把界面切进 live（否则会显示"真实文件"却空空如也）
      const probe = await liveClient.workspaceIdentity().catch(() => null);
      // 探测结果也是会迟到的：已取消时连"连不上"的提示都属于上一个工作区
      if (cancelled()) return null;
      if (!probe) {
        dispatch({
          type: 'NOTICE',
          message: '无法连接本地服务：请先启动 apps/server（npm run start:server）',
        });
        return null;
      }
      if (modeRef.current !== 'live') {
        // 与 switchMode 一致：先同步模式，再派发，避免在途响应读到旧模式
        modeRef.current = 'live';
        dispatch({ type: 'SET_MODE', mode: 'live' });
      }
      const loaded = await loadWorkspace({
        getState: () => stateRef.current,
        dispatch,
        clientFor: (mode) => (mode === 'live' ? liveClient : demoClient),
        isCancelled: cancelled,
        onMultiProjectsCommitted,
        treeOwnership: treeLoader.current.ownership,
      });
      // 加载期间用户接管了：结果不属于当前工作区，交出 null 让恢复流程收手
      if (cancelled()) return null;
      /**
       * 连接成功之后的**独立**布局保存排程（F10）。
       *
       * 与成员证据无关：`verifiedForWrite()` 是不是 null、那一次旁路快照成不成功，
       * 都不影响这次排程——布局保存走 V1 序列化 + 写入许可，是另一条路。
       * 规则在 `scheduleAfterConnect`（生产函数，测试驱动同一份实现）：
       * 先判生命周期资格、再要求真的拿到工作区摘要、最后"先放开身份门禁、再排程"。
       *
       * 旧实例的回调在这里被挡住：它既不放开身份门禁，也不替当前实例排程（R3-03）。
       * StrictMode 的启动恢复活性不靠这里放水，也不靠第二条连接：启动安排本身
       * 保证恢复只在有效挂载世代发出连接（R3A）。
       *
       * 恢复门禁不被绕过：真正落盘时 `gate.allowsWrite()` 仍会再判一次。
       */
      scheduleAfterConnect({
        loaded,
        stillCurrent: () => verificationBridge.ownsLifecycle(runLifecycle),
        releaseIdentity: () => gate.releaseIdentity(),
        schedule: () => { autosaveRef.current?.schedule(); sideDockWake.current?.(); },
      });
      return loaded ? { workspaceKey: loaded.workspaceKey, workspaceMode: loaded.workspaceMode } : null;
    },
    [dispatch, demoClient, gate, liveClient],
  );

  /**
   * 进入 live 并加载工作区；失败（Host 不在线）返回 null，由调用方决定如何降级。
   *
   * `isCancelled()`：恢复流程用它在**每次 await 之后**自检。用户已经切走时，
   * 这里绝不能把界面切进 live——否则会出现"用户切到 Demo 却又冒出真实文件"。
   *
   * TASK-3E-4：这里不再用 `loaded.projects` 登记"可信成员集合"（那是旧链路，
   * 且与 `workspaceKey` 并非同一时刻的事实）。连接成功后改由核验编排器发一次
   * 真实快照，证据只可能来自同一个响应体。
   */
  const connectWorkspace = useCallback(
    async (isCancelled: () => boolean = () => false) => {
      // 本次连接独占一代；恢复流程自带的代次与加载代次任一过期都算取消
      const cancelledByEpoch = loadEpoch.current.start();
      /*
       * 生命周期在**发出之前**记下：连接正文里有多个 await，期间实例可能被卸载。
       * 回来之后那次布局排程要先确认"我还是这个实例"（R3-03）。
       */
      const runLifecycle = verificationBridge.lifecycleToken();
      /*
       * 业务票据在**代次推进之后**领取：它代表"这一代连接"。
       * 若在 `start()` 之前领，票据里的 epoch 会立刻过期，结算时被自己判成 not-current。
       */
      const op = verificationBridge.beginConnect();
      // 连接 = 换一份工作区：旧证据与旧票据立即作废（作废不可逆，只能靠新核验恢复）
      verificationBridge.invalidate('stale');
      // 重新连接等于换一份层表：上一代所有逐层请求立即失效（R1-02）
      treeLoader.current.invalidateAll();
      const cancelled = () =>
        connectionCancelled({
          externallyCancelled: isCancelled(),
          epochCancelled: cancelledByEpoch(),
          lifecycleCurrent: verificationBridge.ownsLifecycle(runLifecycle),
        });
      /**
       * 连接结果在这里落地：只有"确实连上且是 Multi"才允许核验（§7.2）。
       * 取消 / 连不上 / 列表读取失败都不得借一次快照把证据"补"出来——
       * 那等于绕过连接结果，用一个旁路请求宣称工作区可信。
       */
      let connected: { workspaceKey: string | null; workspaceMode: WorkspaceMode } | null = null;
      let publishedKey: string | null = null;
      let publishedRevision: number | null = null;
      let publishedIds: string[] = [];
      try {
        connected = await connectOnce(cancelled, runLifecycle, key => {
          publishedKey = key;
          publishedRevision = keyRevision.current();
          publishedIds = stateRef.current.projects.map(p => p.projectId).sort();
        });
        return connected;
      } finally {
        /*
         * 不 await：恢复流程不该为一次旁路核验多等一个往返；证据落地后
         * 编排器会自己重新排程自动保存。快照失败只让证据停在 unknown，
         * **不改变**已经成功的连接结论。
         *
         * 票据是这次连接**自己的**（DR02），并且把 `cancelled` 一起交给编排器：
         * 真正开启核验之前会再核对一次外部取消条件（§4 要求）。
         * 连接自身的 Demo→Live 由编排器按"合法终态归属"处理，不会因为
         * 发起时是 Demo 就被判成过期（DR01）。
         */
        const settled = verificationBridge.settleConnect(op, connected, { cancelled });
        // User interaction cancels old tab restoration. It does not mean the
        // still-visible Multi workspace should lose membership verification forever.
        // Retire the old ticket first, then make one independent read with a new ticket.
        if (!connected && publishedKey !== null && isCancelled()) {
          const idsMatch = (ids: string[]) => JSON.stringify(ids.slice().sort()) === JSON.stringify(publishedIds);
          const sameWorld = () => !cancelledByEpoch() && verificationBridge.ownsLifecycle(runLifecycle)
            && modeRef.current === 'live' && stateRef.current.mode === 'live'
            && stateRef.current.workspaceMode === 'multi' && stateRef.current.workspaceKey === publishedKey
            && keyRevision.current() === publishedRevision
            && idsMatch(stateRef.current.projects.map(p => p.projectId));
          void settled.then(report => {
            // Null connect can also retire as not-current when it already
            // performed the legitimate Demo -> Live transition. The retired
            // ticket is never used to authorize the new read.
            if (report.status !== 'skipped' || (report.why !== 'not-requested' && report.why !== 'not-current')) return;
            if (!shouldResyncAfterTakeover({ connected: false, published: publishedKey !== null,
              externallyCancelled: isCancelled(), sameWorld: sameWorld(), identityPending: gate.identityPending(),
              pendingOperations: verificationBridge.pendingOperations(), tainted: verificationBridge.tainted() })) return;
            // The original recovery is still cancelled; this resync cannot restore tabs.
            return addProject.resync(undefined, {
              current: () => sameWorld() && !gate.identityPending() && !verificationBridge.tainted()
                && verificationBridge.pendingOperations() <= 1,
              acceptsProjects: projects => idsMatch(projects.map(p => p.projectId)),
            });
          }).catch(() => { /* failure remains fail-closed, never retry blindly */ });
        }
      }
    },
    [connectOnce, verificationBridge, addProject, gate, keyRevision],
  );

  const restorer = useMemo(
    () =>
      createWorkspaceRestorer({
        getState: () => stateRef.current,
        getMode: () => modeRef.current,
        dispatch,
        store,
        marksStorage: storage,
        probeIdentity: async () => {
          const epoch = loadEpoch.current.current(), revision = keyRevision.current();
          const lifecycle = verificationBridge.lifecycleToken();
          const result = await liveClient.workspaceIdentity().catch(() => null);
          return loadEpoch.current.current() === epoch && keyRevision.current() === revision
            && verificationBridge.ownsLifecycle(lifecycle) ? result : null;
        },
        gate,
        connectLive: connectWorkspace,
        // 恢复流程是唯一允许回收"本页面上一轮旧 View"的入口（UX-02C-02-R1.1）：
        // 普通点击与 refreshCleanTab 的临时打开都不得申请回收。
        openInBackground: (node, projectId) =>
          opener.openNode(node, projectId, { background: true, reclaimPage: true }),
        /*
         * 两个窗格指向同一份文档时（V1 记录里很常见），第二格必须**自己**的 Host View：
         * 复用第一格那个 viewId 会让"关一格死两格"。这里真的再向 Host 开一次。
         */
        openViewInGroup: (docId, groupId, options) => wiring.openViewInGroup(docId, groupId, options),
        /**
         * 恢复被接管后，回收那些再也不会被重开的文件的本页面旧 View（R1.2-01）。
         * 只清理、不打开：不读盘、不建会话、不动草稿（脏视图的关闭由 Host 拒绝）。
         */
        reclaimStaleViews: (tabs) => opener.reclaimStaleViews(tabs),
        // 终态后再排一次写入：此时标签已经全部登记完，写下去的是完整状态（AS-04）
        onSettled: () => { autosaveRef.current?.schedule(); sideDockWake.current?.(); },
      }),
    [connectWorkspace, dispatch, gate, instanceActions, opener, storage, store, liveClient, verificationBridge],
  );
  // opener 通过 ref 读"恢复是否在进行"，因此这里必须在渲染期把它指到当前实例
  restorerRef.current = restorer;

  /**
   * 未保存标记的运行时端口（TASK-3C）：批次身份由 restorer 提供，
   * 当前 key 在**调用时**读取（身份同步期间会变）。
   */
  const markPort = useMemo(
    () => createMarkRuntimePort(restorer, () => stateRef.current.workspaceKey),
    [restorer],
  );
  /** NOTICE 去重：同一 key 同一状态只提示一次（TASK-3C §F）。 */
  const marksNoticeGate = useMemo(() => createNoticeGate(), []);
  /**
   * 同一次写入内的提示优先级（TASK-3D §D1-6）。
   *
   * `notice` 在 reducer 里是单值，后派发的会覆盖先派发的。标记通道的失败（"旧记录
   * 可能已被改写""清理未能确认"）比"布局没存上"更需要用户注意，因此由协调器记下
   * **本次写入**是否已经提示过，让 V1 的布局提示让位（而不是把它顶掉）。
   * 规则只有一份实现（`autosave-notice.ts`），测试用的也是同一份。
   */
  const writeNotice = useMemo(() => createWriteNoticeCoordinator(), []);

  const autosave = useMemo(
    () =>
      createWorkspaceAutosave({
        store,
        gate,
        /*
         * 标记通道（TASK-3C）：Gate 之后、snapshot 之前。
         * - 失败由 Writer 的报告 + NOTICE 负责，异常不会冒泡到 V1；
         * - `alive` 必须显式判定：没有可信项目列表时宁可不写。
         */
        marks: () => {
          // 同一次写入从这里开始：清掉上一次的提示记录
          writeNotice.beginWrite();
          const current = stateRef.current;
          const report = writeMarksIfAllowed(
            {
              mode: current.mode,
              workspaceKey: current.workspaceKey,
              workspaceMode: current.workspaceMode,
              tabs: current.tabs,
            },
            markPort,
            {
              storage,
              retainStoredMarks: true,
              alive: aliveForWrite({
                mode: current.mode,
                workspaceMode: current.workspaceMode,
                workspaceKey: current.workspaceKey,
                projects: current.projects,
                /*
                 * TASK-3E-4：唯一入口。`verifiedForWrite()` 每次都读**实时**归属，
                 * 发现证据已经不属于当前代次 / 摘要 / 成员集合就**当场作废**并返回 null。
                 * 这里刻意不缓存：在 await 两侧保存这个值，等于把"过期的可信"留在手里。
                 */
                verified: verificationBridge.verifiedForWrite(),
                identityPending: gate.identityPending(),
              }),
            },
          );
          const text = marksNoticeGate.take(current.workspaceKey, report);
          writeNotice.recordMarksNotice(text);
          if (text !== null) dispatch({ type: 'NOTICE', message: text });
        },
        /*
         * TASK-3D §D1：定时写入的真实结果也要能被用户看见。
         * 只有 `quota` / `unavailable` 有文案；标记通道刚提示过的，让位不覆盖。
         */
        onOutcome: (outcome) => {
          const text = writeNotice.settle(outcome, stateRef.current.workspaceKey);
          if (text !== null) dispatch({ type: 'NOTICE', message: text });
        },
        // 只在"已连接工作区"时才产出快照（serialize 自己也会拒绝 demo / 无摘要）。
        // `serializeWorkspaceForWrite` 额外过一道**写入许可**：形状或组内标签
        // 成员关系写不下时返回 null → `'skipped'`，存储里的有效旧快照一个字节都不动
        // （R4-01 / G 项严格方案 A）。序列化能力本身不受影响。
        snapshot: () =>
          serializeWorkspaceForWrite(stateRef.current, {
            workspaceKey: stateRef.current.workspaceKey,
            // 结转：未处理的未确认内容提示 + 恢复被中断时还没重建的标签。
            // 少了这一步，下一次自动保存就会把它们静默抹掉（DR-03 / AS-05）。
            carryOver: [
              ...restorer.hintBatches().filter(batch => batch.workspaceKey === stateRef.current.workspaceKey).flatMap(batch => batch.tabs),
              ...(restorer.pendingBatch().workspaceKey === stateRef.current.workspaceKey ? restorer.pendingTabs() : []),
            ],
          }),
      }),
    [dispatch, gate, markPort, marksNoticeGate, restorer, storage, store, verificationBridge, writeNotice],
  );
  autosaveRef.current = autosave;

  /**
   * 生命周期 + 启动恢复的**单一所有者**（TASK-3E-4-R1 §9.4 / R2 §F04 / R3 §6.2 / R3A）。
   *
   * `dispose()` 让**生命周期代数 +1**（不可逆）：此前签发的业务票据、此前发出的快照
   * 请求、此前取到的发起凭据全部永久沉默；`attach()` 只恢复"还能不能继续干活"，
   * 上一代的东西不会因为 `disposed` 变回 false 而复活。
   *
   * 启动恢复与生命周期挂在**同一个 effect** 上，保证"启动安排"和"作废"成对：
   * - 只有存在本地记录才启动；没有记录 → 完全保持原来的 demo 启动路径；
   * - `scheduleBootRestore` 把启动推迟到微任务，StrictMode 第一次模拟挂载在真正
   *   恢复之前就被 cleanup 取消，第二次有效挂载才启动完整的 `restorer.restore()`；
   * - cleanup 同时取消尚未开始的启动并 dispose；已经开始的恢复不受 cleanup 撤销，
   *   其异步结果仍由票据 / 代次 / 生命周期资格分别挡住；
   * - **不再**用"补一条裸 connectWorkspace"恢复活性：那条连接会推进 `loadEpoch`
   *   取消原恢复，使原恢复降级成 ui-only，而新连接只加载工作区、不恢复标签。
   *   连接成功只是恢复流程中的一个阶段，不是恢复完成。
   */
  const bootStarted = useRef(false);
  useEffect(() => {
    verificationBridge.attach();
    const cancelBootStart = scheduleBootRestore(() => {
      if (bootStarted.current) return;
      bootStarted.current = true;
      if (!store.readLast() && readPointer(storage).kind !== 'present') return;
      void restorer.restore();
    });
    return () => {
      cancelBootStart();
      verificationBridge.dispose();
    };
  }, [restorer, storage, store, verificationBridge]);

  /**
   * **只读诊断快照**（仅开发/测试构建，R3 / F 项）。
   *
   * 真实浏览器复验需要回答"那个迟到的 View 到底有没有归属"——这个问题只有生命周期
   * 内部状态能回答（窗格标题证明不了任何事）。这里暴露一个**只读**函数，返回当前
   * 权威状态的投影，不提供任何写入通道；`import.meta.env.DEV` 在生产构建里是常量
   * false，因此这段代码不会进入产物。
   *
   * 它不改变任何行为：不派发、不缓存、不参与判定。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    const target = window as unknown as { __wsLifecycle?: () => unknown };
    target.__wsLifecycle = () => {
      const current = getState();
      return {
        mode: current.mode,
        workspaceKey: current.workspaceKey,
        focusedGroupId: current.focusedGroupId,
        layout: current.layoutTree.root.type,
        /* 递归布局复验（E9）需要看到**真实**的树与组，而不是 DOM 的间接推断。 */
        tree: current.layoutTree,
        groups: current.viewGroups,
        notice: current.notice,
        // Dev-only read-only diagnosis for real browser acceptance: distinguish
        // a delayed autosave from a deliberately held recovery/identity gate.
        writeReadiness: (() => {
          const verification = verificationBridge.state();
          const pendingOperations = verificationBridge.pendingOperations();
          const gateAllowsWrite = gate.allowsWrite();
          const restoring = restorer.isRestoring();
          const identityPending = gate.identityPending();
          return {
            gate: gate.state(), gateAllowsWrite, identityPending, restoring,
            verification: verification.kind,
            verificationReason: verification.kind === 'unknown' ? verification.reason : null,
            pendingOperations, tainted: verificationBridge.tainted(),
            ready: current.mode === 'live' && current.workspaceMode === 'multi'
              && current.workspaceKey !== null && gateAllowsWrite && !identityPending
              && !restoring && verification.kind === 'verified'
              && pendingOperations === 0 && !verificationBridge.tainted(),
          };
        })(),
        tabs: current.tabs.map((item) => ({
          docId: item.docId,
          dirty: item.dirty,
          buffer: item.buffer,
          sessionId: item.sessionId,
          documentState: item.documentState,
        })),
        viewInstances: current.viewInstances,
        orphanViews: current.orphanViews,
        retiredViewIds: current.retiredViewIds,
        report: viewLifecycleReport(current, { requireHostView: false }),
      };
    };
    return () => {
      delete target.__wsLifecycle;
    };
  }, [getState]);

  // 界面变化 → 合并写入（拖动分屏等高频变化不会每次都写）
  useEffect(() => {
    autosave.schedule();
  }, [state, autosave]);

  // 离开页面前：同步落盘 + 有未确认内容时弹浏览器原生提醒
  useEffect(() => {
    const flush = (): void => {
      autosave.flush();
    };
    const uninstall = installBeforeUnloadGuard(window, () => needsLeaveGuard(stateRef.current.tabs));
    window.addEventListener('pagehide', flush);
    return () => {
      uninstall();
      window.removeEventListener('pagehide', flush);
    };
  }, [autosave]);

  /**
   * 编辑队列的**归属登记**（R4 / A 项）。
   *
   * 队列按 `docLifecycle` 登记：关闭之后再打开同一个文件是**另一条文档记录**，
   * 必须换一条新队列。旧的 `Map<docId, EditQueue>` 会让新文档复用上一代的队列，
   * 那条队列带着旧 sessionId 与旧生命周期，输不进去也清不掉。
   */
  const queues = useRef(createDocumentQueues<EditSource>());

  /**
   * 保存锁（F02）现在由 `arbiter` 持有：它必须与"关闭已开始"共用同一份同步状态，
   * 否则"保存中"和"关闭中"会各自成立，两边都以为自己有权限。
   *
   * 仍然不能用 `tab.saving` 判定——那是渲染出来的值，晚一拍。
   */
  const isSaving = (docId: string): boolean => arbiter.isSaving(docId);

  /** 幂等地解除保存锁，并确保 `saving` 一定回到 false。 */
  const unlocked = (docId: string): void => {
    arbiter.endSave(docId);
    dispatch({ type: 'TAB_PATCH', docId, patch: { saving: false } });
  };

  const actions = useMemo<DocumentActions>(() => {
    const tabOf = (docId: string): DocTab | undefined =>
      stateRef.current.tabs.find((tab) => tab.docId === docId);

    const markTicket = () => ({
      receipt: captureMarkReceipt(storage, stateRef.current.mode === 'live' ? stateRef.current.workspaceKey : null),
      epoch: loadEpoch.current.current(), revision: keyRevision.current(),
      lifecycle: verificationBridge.lifecycleToken(),
    });
    const consumeIfCurrent = (ticket: ReturnType<typeof markTicket>, docId: string) => {
      const state = getState(), tab = state.tabs.find(t => t.docId === docId);
      if (!ticket.receipt || state.mode !== 'live' || !tab || tab.mode !== 'live'
          || tab.dirty || tab.saving || tab.documentState !== 'CLEAN' || !tab.sessionId
          || state.workspaceKey !== ticket.receipt.workspaceKey
          || loadEpoch.current.current() !== ticket.epoch || keyRevision.current() !== ticket.revision
          || !verificationBridge.ownsLifecycle(ticket.lifecycle) || !gate.allowsWrite()
          || gate.identityPending() || restorer.isRestoring()) return;
      const mark = { projectId: tab.projectId, path: tab.path };
      // Failure is deliberately conservative: preserve historical hints; never
      // convert a successful document operation into a failed save.
      try {
        if (consumeConfirmedMark(storage, ticket.receipt, mark)) {
          restorer.forgetConsumedMark(ticket.receipt.workspaceKey, mark);
          autosaveRef.current?.schedule();
        }
      } catch { /* metadata cleanup is not the document operation */ }
    };

    /**
     * 组内标签激活的装配（R4-01）。
     *
     * 全部读**实时**状态：`getState()` 是同步权威（dispatch 返回即已提交），
     * `openInGroup` 走共享装配并**原样转发选项**——`activateWhen` 在响应回来那一刻
     * 求值，任何一层把它丢了，迟到的绑定就会抢走用户后选的那一格。
     */
    const activationDeps = (): ActivateDeps => ({
      getState: () => stateRef.current,
      dispatch,
      openInGroup: (docId, groupId, options) => wiring.openInGroup(docId, groupId, options),
    });

    /** 资源加载的依赖（与恢复流程共用同一份实现，避免两套加载逻辑）。 */
    const loadDeps = {
      getState: () => stateRef.current,
      dispatch,
      clientFor: (target: ClientMode) => (target === 'live' ? liveClient : demoClient),
      treeOwnership: treeLoader.current.ownership,
    };

    /**
     * 编辑队列：索引为项目限定的 docId。
     * `sessionId` / `viewId` / `projectId` 在创建时固定，之后不随 state 漂移——
     * 项目切换或重新打开都不会把已发出的请求改投到别的会话。
     */
    /**
     * 编辑队列用的 Host View：**只从实例表取**（B3-R1 / D 项）。
     *
     * 两件事必须同时成立：
     * 1. 绝不回退到 `DocTab.viewId`——它只是投影，可能指向一个已经关闭的 View，
     *    拿它发请求就是在用一个失效的能力凭据；
     * 2. 实例还没绑上时先尝试补绑一次（`ensureHostView`），仍然拿不到就
     *    **fail-closed**：这次编辑不同步到 Core，并明确告诉用户。
     *    宁可让"保存被阻止"，也不能让一次静默失败被当成已同步。
     */
    const resolveViewId = async (docId: string): Promise<string | null> => {
      const known = instanceActions.hostViewIdOf(docId);
      if (known !== null) return known;
      return await instanceActions.ensureHostView(docId);
    };

    // Foreground actions never borrow a sibling's Host View or bind a new one implicitly.
    const sourcedViewId = (docId: string, source: EditSource): string | null => {
      const viewId = hostViewForEditSource(stateRef.current, docId, source);
      return viewId !== null && instanceActions.isHostViewUsable(docId, viewId) ? viewId : null;
    };

    /**
     * 一条队列的 apply：把**这一份**缓冲送到 Core。
     *
     * 身份在创建时固定：`docId` / `sessionId` / `projectId` / `lifecycle`。
     * 请求发出前先确认这道身份仍然成立——队列是异步的，排进来的输入可能落在
     * "文档已经关掉又重开"之后。
     */
    const applierFor =
      (docId: string, sessionId: string, projectId: string | null, lifecycle: number) =>
      async (text: string, source?: EditSource): Promise<void> => {
        /*
         * 发送前的仲裁在 `edit-dispatch.ts`（纯 TS，可确定性测试）：
         *
         * - 归属复核（R4 / A5）：排队期间这份记录可能已经被关掉又重开；
         * - 可用性复核（R2 / B）：`resolveViewId` 与真正发出请求之间隔着一次 await，
         *   那个 View 完全可能已经开始被关闭 —— 换同一会话的另一个可用 View；
         * - 使用租约（R2 / B）：请求在飞的时候，关闭方会等它结束，而不是把 View 抽走。
         *
         * 失败一律原样抛出：队列据此记住"最后一次同步失败"，保存流程才不会把旧内容
         * 当成草稿写盘。
         */
        let result;
        try {
          result = await dispatchEdit(
            {
              docId,
              sessionId,
              projectId,
              lifecycle,
              tab: () => {
                const tab = tabOf(docId);
                if (tab === undefined) return null;
                return {
                  docId: tab.docId,
                  projectId: tab.projectId,
                  sessionId: tab.sessionId,
                  mode: tab.mode,
                  baseVersion: tab.baseVersion,
                  revision: tab.revision,
                };
              },
              lifecycleNow: () => docLifecycleOf(stateRef.current, docId),
              resolveViewId: async () => source === undefined ? resolveViewId(docId) : sourcedViewId(docId, source),
              isViewUsable: (viewId) => source === undefined
                ? instanceActions.isHostViewUsable(docId, viewId)
                : sourcedViewId(docId, source) === viewId,
              beginViewUse: (viewId) => arbiter.beginViewUse(docId, viewId),
              endViewUse: (lease) => arbiter.endViewUse(lease),
              applyEdit: (targetSessionId, buffer, expected, viewId) =>
                clientFor(tabOf(docId)?.mode ?? stateRef.current.mode).applyEdit(
                  targetSessionId,
                  buffer,
                  expected,
                  viewId,
                ),
            },
            text,
          );
        } catch (error) {
          const errorCode = (error as { errorCode?: string }).errorCode ?? 'ERR_EDIT_REJECTED';
          dispatch({
            type: 'NOTICE',
            message:
              errorCode === 'ERR_VIEW_NOT_BOUND' || errorCode === 'ERR_VIEW_RELEASED'
                ? '该文档当前没有可用的视图，这次编辑没有同步到 Core（草稿已保留）'
                : `编辑未被接受：${errorCode}（Core 缓冲落后于编辑器，已阻止保存）`,
          });
          throw error;
        }
        // 只回写 Core 的 revision/状态，**不回写内容**：编辑器永远以用户输入为准
        const latest = tabOf(docId);
        /*
         * 回填判定（B4-R3-PRE / 3）：归属 + **生命周期** + revision。
         *
         * 只比 `{docId, projectId, sessionId}` 是不够的：关闭后再恢复出来的标签会
         * 带着快照里的 `sessionId` 重建记录，于是旧记录的响应在"会话相同"的假象
         * 下把 revision 写进新记录。生命周期是那条记录的代次，判据见
         * `doc-identity.ts` 的 `editResponsePatch`（不新增状态权威）。
         */
        const patch = editResponsePatch({
          captured: { docId, projectId, sessionId, lifecycle },
          current:
            latest === undefined
              ? null
              : {
                  projectId: latest.projectId ?? null,
                  docId: latest.docId,
                  sessionId: latest.sessionId ?? null,
                  exists: true,
                  lifecycle: docLifecycleOf(stateRef.current, docId),
                },
          revision: result.revision,
          documentState: result.documentState,
          currentRevision: latest?.revision ?? 0,
          currentDocumentState: latest?.documentState ?? 'CLEAN',
        });
        if (patch !== null) {
          dispatch({ type: 'TAB_PATCH', docId, patch });
        }
      };

    /** 一条队列的工厂：身份（docId / 会话 / 生命周期）在这里固定下来。 */
    const createQueueFor = (
      docId: string,
      sessionId: string,
      projectId: string | null,
      lifecycle: number,
    ): EditQueue<EditSource> => createEditQueue<unknown, EditSource>(applierFor(docId, sessionId, projectId, lifecycle));

    const queueFor = (
      docId: string,
      sessionId: string,
      projectId: string | null,
    ): EditQueue<EditSource> => {
      /*
       * 队列属于**这一条**文档记录（R4 / A5）：关闭后再打开同一个文件会换生命周期，
       * `ensure` 于是另建一条队列，而不是把上一代的队列交给新文档。
       */
      const lifecycle = docLifecycleOf(stateRef.current, docId);
      return queues.current.ensure(docId, lifecycle, () =>
        createQueueFor(docId, sessionId, projectId, lifecycle),
      );
    };

    /**
     * 关闭整份文档的**统一编排**（R2 / C2、D 项）。
     *
     * `closeTab`（全局标签关闭）与 `closeView`（最后一格的关闭）都必须走它：
     * 事务同步立起 → 编辑队列真的同步成功 → 逐格释放 → 只有真的关完才清理本地队列。
     * 两条入口各写一份，就会出现"这个入口保护草稿、那个入口不保护"的分叉。
     *
     * `expectedLifecycle`（R3-PRE）：调用方在**判定那一刻**看到的记录代次。
     * 传入时这里再核一次——关闭的目标必须是那条记录，不是"同一个 docId 现在的
     * 记录"。核对本身是同步的（在第一个 await 之前），因此不会放宽任何时序。
     */
    const closeDocumentFlow = async (
      docId: string,
      expectedLifecycle?: number,
    ): Promise<CloseDocOutcome> => {
      /*
       * `lifecycleBefore` 必须在**第一个 await 之前**取：关闭成功后记录已被删除，
       * 那时再读就是 `undefined`（R3 正是这样把"自己那一代"的判据读没了的）。
       */
      const lifecycleBefore = docLifecycleOf(stateRef.current, docId);
      if (expectedLifecycle !== undefined && lifecycleBefore !== expectedLifecycle) {
        /*
         * 判定之后记录已经被关掉又重开（或换成另一条）：这次关闭属于上一份记录，
         * 不能借同一个 docId 把新记录关掉。
         */
        return { status: 'blocked', closed: 0, errorCode: 'ERR_DOC_REOPENED' };
      }
      /**
       * 本地收尾：只清理**被关掉那一代**的队列，并在记录确实不属于新文档时
       * 才归还编辑代次（R4 / A 项，实现见 `doc-queues.ts`）。
       */
      const settleLocal = (id: string): void => {
        settleClosedDocument({
          queues: queues.current,
          docId: id,
          lifecycleAtStart: lifecycleBefore,
          lifecycleNow: () =>
            id in stateRef.current.docLifecycle ? stateRef.current.docLifecycle[id] : undefined,
          forget: () => opener.forget(id),
        });
        restorer.noteInteraction();
        gate.adopt();
      };
      const outcome = await closeDocumentInTransaction(
        {
          arbiter,
          hasTab: (id) => stateRef.current.tabs.some((item) => item.docId === id),
          editEpochOf: (id) => edits.current.of(id),
          /*
           * 传**真实**队列（R3 / A 项）：R2 在这里写成 `.then(() => undefined)`，
           * 把 `EditFlushResult` 吞掉了——队列失败时关闭照样进行。
           */
          queueOf: (id) => queues.current.get(id),
          draftOf: (id) => stateRef.current.tabs.find((item) => item.docId === id)?.buffer ?? '',
          closeDoc: (id, options) => instanceActions.closeDoc(id, options),
          onClosed: (id) => settleLocal(id),
        },
        docId,
      );
      if (outcome.status === 'missing') {
        /*
         * 记录已经不在（另一个入口关掉了）：做**同一套**归属核验后的本地清理。
         *
         * R3 在这里无条件 `queues.delete(docId)`：如果这份文件已经被重开、并且
         * 新记录已经在编辑，这一行会删掉**新记录**的队列（它的第一批输入于是永不
         * 同步）。现在只清理属于 `lifecycleBefore` 那一代的条目。
         */
        settleLocal(docId);
      }
      return outcome;
    };

    return {
      sideDock,
      openedOrderScope() {
        const current = getState();
        if (!gate.allowsWrite() || gate.identityPending() || restorer.isRestoring() ||
            current.mode !== 'live' || current.workspaceMode !== 'multi') return null;
        const verified = verificationBridge.verifiedForWrite();
        if (!verified || verified.workspaceKey !== current.workspaceKey) return null;
        return { workspaceKey: verified.workspaceKey, epoch: loadEpoch.current.current(), identityRevision: keyRevision.current() };
      },
      addProject,

      /**
       * 重命名显示名称（UX-02B-04A / R1.2）。
       *
       * 四条纪律：
       * 1. 本地预检与 Host 同规则，但**权威仍是 Host**：这里只避免发出注定失败的请求；
       * 2. 只有 `APPLIED` 才写界面，且写的是 Host 返回的摘要（不做乐观改名）；
       * 3. 不动 `workspaceKey` / 层表 / 标签 / 草稿 —— 名称是显示属性，不是路径；
       * 4. **回填前先核验归属**（R1.2 / F03）：加载代次、工作区摘要、项目行身份
       *    任一变化都不写列表。此前只比 `modeRef`，而"切到 Demo 再切回 Live"会让
       *    模式又变回 `live`，旧世界的结果照样落到新世界。
       */
      async renameProject(projectId: string, rawName: string): Promise<ProjectRenameResult> {
        /**
         * 真实请求的**发起归属**（TASK-3E-4-R2 / F06）。
         *
         * 只有真的调用了端口才会赋值：同名改名是"不发请求、直接回 `APPLIED`"的合成
         * 结果（`performProjectRename` 的早退分支），Host 结构修订号没有变化，
         * 不该让证据失效、也不该多发一次核验。
         */
        const sent: { value: OwnershipOrigin | null } = { value: null };
        /**
         * 发起 / 收敛归属都用**同一份**生产凭据 `captureOwnership()`：
         * 它除了 mode / 摘要 / 代次，还带**生命周期代数**（R3-03）。
         * `dispose → attach` 之后 `disposed` 又变回 false、三个业务维度也可能一字未变，
         * 只有代数能区分"这条 APPLIED 属于上一代实例"（基线探针 P5）。
         */
        const currentOrigin = (): OwnershipOrigin => verificationBridge.captureOwnership();
        const result = await performProjectRename(
          {
            mode: () => modeRef.current,
            workspaceKey: () => stateRef.current.workspaceKey,
            epoch: () => loadEpoch.current.current(),
            projects: () => stateRef.current.projects,
            send: (id, name) => {
              // 必须在调用端口**之前**捕获：请求飞行期间每一条判据都可能变
              sent.value = currentOrigin();
              return clientFor('live').renameProject(id, name);
            },
            dispatchRename: (project) => dispatch({ type: 'PROJECT_RENAMED', project }),
          },
          projectId,
          rawName,
        );
        /**
         * Host 结构修订号变了（`ProjectRuntime.renameProject` 每次 `revision += 1`）：
         * 旧证据的 revision 不再是最新。三个条件缺一不可——真的 APPLIED、真的发过请求、
         * 发起归属仍是当前归属（规则在 `shouldInvalidateAfterRename`，与测试共用）。
         *
         * `backfill: 'stale'` 仍然要失效：那表示"Host 已应用，只是这一行不再属于当前
         * 列表"，Host 侧的结构**确实**变了。失效之后立刻做一次**新**核验，
         * 否则重命名会让标记写入永久停在 unknown。
         */
        const origin = sent.value;
        if (
          origin !== null &&
          shouldInvalidateAfterRename({
            outcome: result.outcome,
            origin,
            current: currentOrigin(),
          })
        ) {
          void verificationBridge.afterRename(origin);
        }
        return result;
      },

      /**
       * 只读移除前置检查（UX-02B-04B）。
       * 只用于确认框打开时显示疑似阻断原因；真正放行由 `removeProject` 内部复检决定。
       */
      async removalPrecheck(projectId: string): Promise<RemovalPrecheckOutcome> {
        if (modeRef.current !== 'live') {
          return {
            status: 'REJECTED',
            errorCode: 'ERR_COMMAND_UNSUPPORTED',
            message: '演示模式没有真实项目，无法移除',
            httpStatus: 501,
          };
        }
        try {
          return await clientFor('live').removalPrecheck(projectId);
        } catch {
          return { status: 'REJECTED', errorCode: 'ERR_STORAGE_IO', message: '无法连接本地服务', httpStatus: 0 };
        }
      },

      /**
       * 移除项目（UX-02B-04B）。
       *
       * 编排全在 `remove-project.ts`（纯 TS、可确定性测试）：opId 提交前落定、
       * 超时后按 opId 查持久证据、结果不确定时只读刷新列表且**不自动重试**；
       * 移除成功后接着同步工作区摘要（R1-03），期间写入被门禁拦住（R2-01）。
       * 编排器实例在 Provider 级只装配一次（R2-03），这里只做转发。
       */
      async removeProject(projectId: string): Promise<RemoveUiResult> {
        return removeAction.remove(projectId);
      },

      /** 本地危险状态（R2-02）：确认框据此提前拦住，不替代 Host 门禁。 */
      localRemovalBlockers(projectId: string): RemoveBlockerCode[] {
        return removeAction.localBlockers(projectId);
      },

      /**
       * 真实创建（UX-02C-01）：只转发，不推断结果。
       * Demo / Legacy / 静态 Multi 在这里与 Host 一起明确"不支持"，
       * 不会出现"演示树里长出一个假节点"。
       */
      async createEntry(projectId, parentDir, name, kind) {
        const current = stateRef.current;
        if (current.mode !== 'live' || current.workspaceMode !== 'multi') {
          return {
            status: 'REJECTED' as const,
            errorCode: 'ERR_COMMAND_UNSUPPORTED',
            message: '当前模式不提供真实创建',
            httpStatus: 501,
          };
        }
        return liveClient.createEntry(projectId, parentDir, name, kind);
      },

      /**
       * 创建成功后的层同步：`treeLoader.load(..., append=false)` 会为这一层
       * 领取**新的**归属票据，上一代在途响应立即失效；其它项目、其它层、
       * 标签与草稿一概不动，也不递归扫描整棵树。
       */
      async refreshTreeLevel(projectId, dir, options) {
        const projectKey = projectId ?? '';
        if (options?.expand && dir !== '') {
          const levels = stateRef.current.treeByProject[projectKey] ?? {};
          const folder = Object.values(levels)
            .flatMap((level) => level.entries)
            .find((node) => node.kind === 'folder' && (node.path ?? '') === dir);
          // 只展开树里真实存在的节点；分页还没加载到的层不假装已经可见
          if (folder) {
            dispatch(
              projectId
                ? { type: 'EXPAND_PROJECT_NODE', projectId: projectKey, path: folder.id }
                : { type: 'EXPAND_NODE', path: folder.id },
            );
          }
        }
        await treeLoader.current.load(projectId, dir, false);
      },

      /* ---- UX-02C-02：真实改名 / 移动 ---- */

      async renameEntry(projectId, sourcePath, name, sourceAnchor) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return unsupportedStructure();
        }
        return liveClient.renameEntry(projectId, sourcePath, name, sourceAnchor);
      },

      /**
       * 此刻的世界票据（R2.1 / B01）。
       *
       * 与 `metadataIdentityKey()` 同一组维度，但**保留结构化字段**：意图里要能
       * 分别核验"模式换了"和"代次换了"，给用户的文案也不同。
       */
      structureWorld(): StructureWorld {
        const current = stateRef.current;
        return {
          mode: current.mode,
          workspaceMode: current.workspaceMode,
          workspaceKey: current.workspaceKey,
          epoch: loadEpoch.current.current(),
        };
      },

      async moveEntry(projectId, sourcePath, targetParentDir, name, sourceAnchor, targetAnchor) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return unsupportedStructure();
        }
        return liveClient.moveEntry(
          projectId,
          sourcePath,
          targetParentDir,
          name,
          sourceAnchor,
          targetAnchor,
        );
      },

      /**
       * 只有 Host 明确 APPLIED 才走到这里。
       *
       * 编排在 `structure-refresh.ts`（纯 TS）：迟到的旧路径加载结果由
       * `invalidateLevel` 推进该层请求代次作废；`TREE_STRUCTURE_CHANGED` 删掉旧层
       * 缓存 / 展开 / 选择记录；随后只重新取源父层与目标父层，不递归扫描整棵树。
       *
       * R2.1：每一段副作用之前都按**发起提交时冻结的世界**重新核验。跨世界时
       * 只留一条全局提示（Host 确实改完了），绝不把结果写进这一屏。
       */
      async copyEntry(projectId, sourcePath, targetParentDir, name, sourceAnchor, targetAnchor) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi' || !liveClient.copyEntry) return unsupportedStructure();
        return liveClient.copyEntry(projectId, sourcePath, targetParentDir, name, sourceAnchor, targetAnchor);
      },

      async applyCopyChange(outcome, intent) {
        const result = await applyCopyChangeWithOwnership({
          start: intent.world, outcome, host: structureRefreshHost(),
        });
        if (result === 'stale') dispatch({ type: 'NOTICE', message: '文件已复制，但工作区已切换；请在原项目中查看副本' });
        return result;
      },

      async applyStructureChange(outcome, intent) {
        const result = await applyStructureChangeWithOwnership({
          start: intent.world,
          outcome,
          host: structureRefreshHost(),
        });
        if (result === 'stale') {
          dispatch({
            type: 'NOTICE',
            message: staleStructureNotice(
              outcome,
              structureWorldProblem(intent.world, currentStructureWorld()),
            ),
          });
        }
        return result;
      },

      /** UNKNOWN：恰好一次只读核对源位置与目标位置，不重发、不改草稿、不推断成功。 */
      async checkStructureLocations(projectId, sourceParentDir, targetParentDir, intent) {
        return checkStructureLocationsWithOwnership({
          start: intent.world,
          projectId,
          sourceParentDir,
          targetParentDir,
          host: structureRefreshHost(),
        });
      },

      /**
       * 拒绝即"这一层关于源对象的缓存已经过期"（UX-02C-02-R2 / R2.1）。
       *
       * 只有源对象真的变了（`ERR_ENTRY_SOURCE_CHANGED` / `ERR_RESOURCE_NOT_FOUND`）
       * 才重取；其余拒绝不动层表。跨世界时不发任何请求。
       */
      async refreshStructureSourceParent(projectId, sourcePath, intent) {
        return refreshStructureSourceParentWithOwnership({
          start: intent.world,
          projectId,
          sourcePath,
          host: structureRefreshHost(),
        });
      },

      /** 目标身份变化：重取目标目录所属父层（根目标重取根层）。 */
      async refreshStructureTargetParent(projectId, targetParentDir, intent) {
        return refreshStructureTargetParentWithOwnership({
          start: intent.world,
          projectId,
          targetParentDir,
          host: structureRefreshHost(),
        });
      },

      /* ---- UX-02C-03-P1：工作台隐藏 / 取消隐藏 ---- */

      async hideEntry(projectId, path) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return unsupportedVisibility('当前模式不提供工作台隐藏');
        }
        return liveClient.hideEntry(projectId, path);
      },

      async unhideEntry(projectId, path) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return unsupportedVisibility('当前模式不提供取消隐藏');
        }
        return liveClient.unhideEntry(projectId, path);
      },

      /**
       * 只重取**受影响的那几层**：父层 + 该路径下已经加载过的层。
       *
       * 为什么要带上下面的层：隐藏一个目录后，它的子行要标成"随上级隐藏"。
       * 子层缓存是在隐藏之前取的，不重取就会缺少这个标记（行还在、标记没有，
       * 用户无法判断"这是我自己隐藏的，还是被父目录带下去的"）。
       *
       * 只处理**已加载**的层（用户展开过才会存在），不会递归扫描磁盘。
       */
      async applyVisibilityChange(projectId, path) {
        const levels = stateRef.current.treeByProject[projectId] ?? {};
        const below = Object.keys(levels)
          .filter((dir) => dir === path || dir.startsWith(`${path}/`))
          .sort((a, b) => a.length - b.length);
        const parent = parentDirOfEntry(path);
        treeLoader.current.invalidateLevel(projectId, parent);
        await treeLoader.current.load(projectId, parent, false);
        for (const dir of below) {
          treeLoader.current.invalidateLevel(projectId, dir);
          await treeLoader.current.load(projectId, dir, false);
        }
      },

      /* ---- UX-02C-04：资源标注名 / 标签 / 行颜色 ---- */

      async setResourceMetadata(projectId, path, patch, expect, gate) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return unsupportedMetadata('当前模式没有工作区配置，无法保存资源标注');
        }
        return liveClient.setResourceMetadata(projectId, path, patch, expect, gate);
      },

      async clearResourceMetadata(projectId, path, expect, scope, gate) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return unsupportedMetadata('当前模式没有工作区配置，无法清除资源标注');
        }
        return liveClient.clearResourceMetadata(projectId, path, expect, scope, gate);
      },

      metadataIdentityKey() {
        const current = stateRef.current;
        return metadataSessionKeyOf({
          mode: current.mode,
          workspaceMode: current.workspaceMode,
          workspaceKey: current.workspaceKey,
          epoch: loadEpoch.current.current(),
        });
      },

      metadataTargetState(projectId, path) {
        const current = stateRef.current;
        const levels = current.treeByProject[projectId];
        if (path === '') {
          /*
           * 项目根不是磁盘条目：它"还在"的判据是这个项目仍在项目表里，
           * 身份凭据是根层的 `projectAnchor`（根令牌的摘要）。
           */
          const present = current.projects.some((project) => project.projectId === projectId);
          return { present, anchor: levels?.[ROOT_LEVEL]?.projectAnchor ?? null };
        }
        const level = levels?.[parentDirOfEntry(path)];
        const row = level?.entries.find((node) => (node.path ?? '') === path);
        // 锚在层表的锚表里（不放进条目：保存换 inode 不该让"条目集合"变化）
        return { present: row !== undefined, anchor: level?.anchors?.[path] ?? null };
      },

      /**
       * 只重取该路径的父层（`''` 即项目根层，那里带着 `projectMeta`）。
       *
       * 不做"递归刷新所有子层"：标注是行级展示，子层的条目没有变化。
       * 也不动标签、草稿、展开状态与选中项。
       */
      async applyMetadataChange(projectId, path) {
        const parent = path === '' ? '' : parentDirOfEntry(path);
        treeLoader.current.invalidateLevel(projectId, parent);
        await treeLoader.current.load(projectId, parent, false);
      },

      /* ---- UX-02C-03-P2-02：回收区 ---- */

      async listTrash(projectId) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return {
            status: 'REJECTED' as const,
            errorCode: 'ERR_COMMAND_UNSUPPORTED',
            message: '当前模式没有回收区',
            httpStatus: 501,
          };
        }
        return liveClient.listTrash(projectId);
      },

      async trashEntry(projectId, path, opId) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return {
            status: 'REJECTED' as const,
            projectId,
            opId,
            errorCode: 'ERR_COMMAND_UNSUPPORTED',
            message: '当前模式不提供真实回收',
            httpStatus: 501,
          };
        }
        return liveClient.trashEntry(projectId, path, opId);
      },

      async restoreTrash(projectId, opId, gate) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return {
            status: 'REJECTED' as const,
            projectId,
            opId,
            errorCode: 'ERR_COMMAND_UNSUPPORTED',
            message: '当前模式没有回收区',
            httpStatus: 501,
          };
        }
        return liveClient.restoreTrash(projectId, opId, gate);
      },

      async queryTrashOp(projectId, opId) {
        if (stateRef.current.mode !== 'live' || stateRef.current.workspaceMode !== 'multi') {
          return {
            status: 'REJECTED' as const,
            errorCode: 'ERR_COMMAND_UNSUPPORTED',
            message: '当前模式没有回收区',
            httpStatus: 501,
          };
        }
        return liveClient.queryTrashOp(projectId, opId);
      },

      async setShowHidden(value) {
        if (showHiddenRef.current === value) return;
        // 先同步推进镜像：随后那次重新拉取必须就已经是"新视图"
        showHiddenRef.current = value;
        dispatch({ type: 'SET_SHOW_HIDDEN', value });
        // 所有项目的已加载层都代表"旧视图"：整层作废后按需重取
        for (const project of stateRef.current.projects) {
          treeLoader.current.invalidateProject(project.projectId);
          dispatch({ type: 'TREE_RESET', projectId: project.projectId });
        }
        const active = stateRef.current.activeProjectId;
        if (active) await treeLoader.current.load(active, '', false);
      },

      async openNode(
        node: ResourceNodeState,
        projectId?: string | null,
        options?: { targetGroupId?: string },
      ) {
        // 用户主动打开：恢复流程不得再把窗格指回旧位置（S11-C）
        restorer.noteInteraction();
        // 结构化操作 = 接管恢复（AS-05）：此后当前界面才是权威，提交时合并结转标签
        gate.adopt();
        // 打开/刷新/并发/模式切换的全部时序处理都在 open-document.ts：
        // 这里只转发，避免把异步归属判定散落在组件里（G2-R1）。
        const ticket = markTicket();
        const outcome = await opener.openNode(node, projectId, options);
        if (outcome.ok && !outcome.reopened && outcome.dirty === false) consumeIfCurrent(ticket, outcome.docId);
      },

      /**
       * 把已经打开的文档放进指定组，必要时为这一格开一个**属于它的** Host View。
       *
       * 调用点是新工作区的三个入口：分屏之后的新窗格、休眠组恢复、以及全局标签
       * 点击（激活到当前聚焦组）。三者都需要"内容立刻可见 + Live 下真的能编辑"，
       * 因此都走这一条生产动作，而不是各自去凑一个实例。
       */
      async bindDocToGroup(docId: string, groupId: string) {
        const tab = tabOf(docId);
        if (!tab) return;
        /*
         * 休眠组不绑定：`splitPane` 只在可见窗格里分配 Host View。往休眠组里开一个
         * View，用户看不见却会一直占着服务端资源，而且下次恢复时它会是一个孤儿。
         */
        if (!visibleGroupIds(stateRef.current.layoutTree).includes(groupId)) return;
        const existing = instanceFor(stateRef.current.viewInstances, groupId, docId);
        if (existing !== null && existing.hostViewId !== null) return;
        // demo / 没有会话：内容已经在本地缓冲里，没有（也不需要）Host View
        if (tab.mode !== 'live' || !tab.sessionId) return;
        /*
         * 走**共享装配**并原样转发选项（R2 / A 项的静态守卫就在盯这一行）：
         * `activateWhen` 在响应回来那一刻才求值——请求在途期间用户可能已经在这一格
         * 换成了别的文档，那时再把旧文档顶回前台，就是"迟到的响应抢了显示"。
         *
         * 判定本身在 `group-activation.ts`（纯 TS）：它可以被 `node:test` 逐个分支
         * 钉住，而留在这个 `.tsx` 闭包里就只能靠读源码守（变异 M8 一开始就是没有
         * 用例咬住的）。
         */
        const expectedViewInstanceId = existing?.viewInstanceId ?? allocateViewInstanceId(stateRef.current.viewInstances, groupId, docId);
        const outcome = await wiring.openInGroup(docId, groupId, {
          activateWhen: () =>
            shouldActivateOnBind({
              group: stateRef.current.viewGroups[groupId],
              expectedViewInstanceId,
              visible: visibleGroupIds(stateRef.current.layoutTree).includes(groupId),
            }),
        });
        if (outcome.status === 'rejected' || outcome.status === 'failed') {
          dispatch({
            type: 'NOTICE',
            message: `无法在另一格打开 ${tab.title}：${outcome.errorCode ?? '未知原因'}`,
          });
        }
      },

      /**
       * 逐层加载（UX-02B-TREE 契约 B.2）。
       *
       * 一层一个 `TREE_LEVEL_BEGIN` → 一次 `listTree` → `TREE_LEVEL_PAGE`；
       * 同层已有在途请求时不重复发（单飞），迟到结果在切回 demo 后丢弃。
       */
      async loadTreeLevel(projectId, dir, append) {
        // 归属判定、单飞、迟到响应丢弃全在 `tree-load.ts`（纯 TS，可确定性测试）
        await treeLoader.current.load(projectId, dir, append);
      },

      async restoreWorkspace() {
        // 没有记录时什么都不做，避免在纯 demo 启动里凭空连 Host
        if (!store.readLast()) return null;
        return restorer.restore();
      },

      editDoc(docId: string, text: string, source?: EditSource) {
        const tab = tabOf(docId);
        if (!tab || (source !== undefined && !admitsEditSource(stateRef.current, docId, source, 'edit'))) return;
        // 保存期间的输入一律丢弃：Core 正在比较版本，不能让缓冲在保存途中继续变化
        if (isSaving(docId)) return;
        /*
         * 关闭事务期间**仍然接受**输入（R2 / B 项）：已经敲进去的字符不能因为
         * 一次关闭就消失。这里只告诉事务"被打断了"，由它自己停止并保留草稿；
         * 绝不反过来丢掉用户这次输入。
         */
        arbiter.noteEdit(docId);
        // 本地编辑代次（G2-R1）：任何在途的磁盘读取都在此作废，避免旧内容覆盖草稿
        opener.noteLocalEdit(docId);
        restorer.noteInteraction();
        // 改动正文同样属于"用户已经接管"：提交时不得丢掉还没重建的旧标签
        gate.adopt();
        dispatch({ type: 'EDIT_DOC', docId, text });
        if (tab.mode !== 'live' || !tab.sessionId) return;
        // Remember the newest admitted origin even when a transaction postpones synchronization.
        const queue = queueFor(docId, tab.sessionId, tab.projectId);
        queue.rememberSource?.(source);
        /*
         * 模式切换期间**只更新缓冲、不排队列**（R3 / C 项）：排队列会去打
         * `ensureHostView`，在这个窗口里再建一个 Host View，而它马上就要被拆掉。
         * 切换一旦因这次输入中止，`mode-switch.ts` 会把脏草稿重新排进队列。
         */
        if (arbiter.isModeSwitching()) return;
        /*
         * 整份关闭的事务期间同样只更新缓冲（R4 / C 项）。
         *
         * R2/R3 在这里照样排队列，于是这次编辑会带着**正在被归还**的那个 Host View
         * 发出去：Host 已经执行了 close，编辑只会拿到 403，队列把 `lastSynced`
         * 留在 null。R4 之后保存能重试（`flushLatest`），但更根本的是不该拿一个
         * 正在被拆掉的视图发请求。缓冲已经由上面的 `EDIT_DOC` 落地，关闭事务会看到
         * `interruptedByEdit` 并保留草稿。
         */
        if (arbiter.isDocClosing(docId)) return;
        if (source !== undefined && source.instance.hostViewId === null) return;
        queue.schedule(text, source);
      },

      async saveTab(docId: string, source?: EditSource) {
        const tab = tabOf(docId);
        if (!tab || (source !== undefined && !admitsEditSource(stateRef.current, docId, source, 'save'))) return;
        // 用 ref 判定（而不是 tab.saving）：后者要等一次渲染才更新
        if (isSaving(docId)) {
          dispatch({ type: 'NOTICE', message: '正在保存中，请稍候' });
          return;
        }
        if (arbiter.isDocClosing(docId)) {
          // 关闭事务已经开始：此时保存会与"关闭在途"抢同一个 Host View，明确拒绝
          dispatch({ type: 'NOTICE', message: '正在关闭该文档，暂时不能保存（草稿已保留）' });
          return;
        }
        if (arbiter.isModeSwitching()) {
          // 切换期间回收 Host View 与写盘会抢同一个视图（R3 / C 项）
          dispatch({ type: 'NOTICE', message: '正在切换工作区模式，暂时不能保存（草稿已保留）' });
          return;
        }

        const mode = tab.mode;
        const client = clientFor(mode);
        /*
         * `beginSave` 的返回值必须处理（R3 / C 项）：它可能因为"已经在保存 /
         * 有关闭事务 / 有模式切换租约"而拒绝。忽略它 = 保存与拆除同时进行。
         */
        if (!arbiter.beginSave(docId)) {
          dispatch({ type: 'NOTICE', message: '该文档正在执行其它操作，暂时不能保存（草稿已保留）' });
          return;
        }
        const ticket = markTicket();
        dispatch({ type: 'TAB_PATCH', docId, patch: { saving: true } });

        /**
         * 保存期间持有的 View 使用租约（R2 / D 项）：写盘可能要用一个 View 很久，
         * 期间任何关闭都不许把那个 View 拆掉（`beginClose` 也会因保存锁直接拒绝）。
         */
        let saveLease: ViewUseLease | null = null;
        try {
          if (mode === 'demo') {
            const outcome = await client.saveDocument(tab.sessionId ?? '', '');
            dispatch({
              type: 'SAVE_RESULT',
              docId,
              status: 'DEMO',
              errorCode: null,
              dirty: false,
              documentState: 'DEMO',
              baseVersion: outcome.contentVersion ?? tab.baseVersion,
              revision: null,
              notice: '演示保存：仅清除未保存标记，没有写入任何磁盘文件',
            });
            return;
          }

          if (!tab.sessionId || !tab.baseVersion) {
            dispatch({ type: 'NOTICE', message: '缺少版本基线（会话未成功建立），无法保存' });
            return;
          }

          const sessionId = tab.sessionId;
          const buffer = tab.buffer;
          /*
           * 保存前必须有一条属于**当前生命周期**的队列（R4.1 / P0）。
           *
           * R4 在这里写的是"没队列就等于已同步"——而关闭事务期间 `editDoc` 只更新
           * 缓冲不排队列，关闭中止之后没有人补建，于是这次保存会把 Core 里的旧内容
           * 当成新草稿写盘，还把标签标成干净。现在交给 `syncDraftForSave`：脏文档
           * 没有队列就**新建**一条并把完整缓冲发上去，结论只认 `EditFlushResult`。
           */
          const lifecycle = docLifecycleOf(stateRef.current, docId);
          /*
           * 写盘需要一个属于这个会话的 Host View（B3-R1）。提前解析：
           * 拿不到就不要发起保存——多视图模式下 `/api/save` 会整条拒绝，
           * 而"发出去失败"与"根本没发"对用户的含义完全不同。
           */
          const saveViewId = source === undefined ? await resolveViewId(docId) : sourcedViewId(docId, source);
          saveLease = arbiter.beginViewUse(docId, saveViewId);
          if (saveViewId === null) {
            dispatch({
              type: 'NOTICE',
              message: '该文档当前没有可用的视图，无法保存（草稿已保留）',
            });
            unlocked(docId);
            return;
          }

          // 保存前的门禁：草稿必须已同步到 Core，否则不发起写盘（F01）
          const result = await runSaveFlow({
            buffer,
            sync: async () =>
              (
                await syncDraftForSave({
                  queues: queues.current,
                  docId,
                  lifecycle,
                  // 用**此刻**的脏标记：解析视图的那次 await 期间可能又有输入
                  dirty: tabOf(docId)?.dirty ?? tab.dirty,
                  buffer,
                  source,
                  create: () => createQueueFor(docId, sessionId, tab.projectId, lifecycle),
                })
              ).result,
            commit: () =>
              client.saveDocument(
                sessionId,
                tabOf(docId)?.baseVersion ?? (tab.baseVersion as string),
                /*
                 * 只用发起保存时解析到的、属于这个会话的有效实例 View。
                 * 不再读 `tab.viewId`：它可能已经被关闭（D 项的核心风险）。
                 */
                saveViewId,
              ),
          });

          dispatch({
            type: 'SAVE_RESULT',
            docId,
            status: result.status,
            errorCode: result.errorCode,
            dirty: result.dirty,
            documentState: result.documentState,
            baseVersion: result.baseVersion,
            revision: result.revision,
            // 项目级失败（根失效/会话失效）时服务端可能不带正文：
            // 这里**从不**用保存响应覆盖 buffer，因此缺失 content 不会清空草稿。
            notice: result.notice,
          });
          if (result.status === 'COMMITTED' && result.dirty === false && result.document?.dirty === false
              && result.contentVersion && docLifecycleOf(getState(), docId) === lifecycle) consumeIfCurrent(ticket, docId);
        } catch {
          // 兜底：任何未预期异常都必须收敛为 UNKNOWN，且保留草稿（绝不留下永久 SAVING）
          dispatch({
            type: 'SAVE_RESULT',
            docId,
            status: 'UNKNOWN',
            errorCode: 'ERR_OUTCOME_UNKNOWN',
            dirty: true,
            documentState: 'OUTCOME_UNKNOWN',
            baseVersion: null,
            revision: null,
            notice: '保存流程异常：结果未确认，草稿已保留',
          });
        } finally {
          arbiter.endViewUse(saveLease);
          unlocked(docId);
        }
      },

      async closeTab(docId: string) {
        const tab = tabOf(docId);
        if (!tab) return;
        if (isSaving(docId)) {
          dispatch({ type: 'NOTICE', message: '正在保存中，暂时不能关闭' });
          return;
        }
        const expectedLifecycle = docLifecycleOf(stateRef.current, docId);
        if (tab.dirty && tab.mode === 'live') {
          const saved = await saveBeforeClose({
            docId,
            expectedLifecycle,
            getState,
            confirm: () => window.confirm('该文件有未保存修改。确定后将先保存到磁盘，再关闭；取消会保留文档和草稿。'),
            save: () => this.saveTab(docId),
          });
          if (saved === 'dismissed') return;
          if (saved !== 'saved') {
            dispatch({
              type: 'NOTICE',
              message: saved === 'stale'
                ? '文档状态已变化，已取消关闭（草稿已保留）'
                : '保存未成功，文档仍保持打开，草稿已保留',
            });
            return;
          }
        }
        if (tab.dirty && tab.mode === 'demo') {
          if (!window.confirm('该标签有未保存的演示修改，仍要关闭吗？')) return;
        }

        const outcome = await closeDocumentFlow(docId, expectedLifecycle);

        if (outcome.status === 'blocked') {
          dispatch({
            type: 'NOTICE',
            message: `关闭被拒绝：${closeErrorText(outcome.errorCode)}（草稿已保留）`,
          });
          return;
        }
        if (outcome.status === 'failed') {
          dispatch({
            type: 'NOTICE',
            message: `关闭失败：${outcome.errorCode ?? '未知原因'}（标签已保留）`,
          });
          return;
        }
      },

      /**
       * 关闭**一格**（R2 / A–C；B4-R3-PRE 收敛入口）。
       *
       * 判定与执行分离在 `close-view.ts`（纯 TS）：
       *
       * - **判定同步发生**：目标实例、保存/切换/在途关闭、剩余格数、草稿与模式，
       *   全都在任何 await 之前读完，给出唯一一条计划；
       * - **计划原样执行**：关一格就只关那一格，关整份就只关整份，中途不再重新
       *   解释"现在还有几格"——否则一次 `await` 就能把"关一格"变成"关整份"；
       * - **整份关闭不带前置同步**：编辑队列的刷新在 `closeDocumentFlow` 的事务
       *   之内完成（事务在第一个 await 之前立起），入口不再抢先发 `/api/edit`；
       * - 最后一格的 live 未保存草稿 → 明确拒绝（与 `closeTab` 同一条策略），
       *   demo 未保存 → 走既有丢弃确认。
       */
      async closeView(viewInstanceId: string) {
        const gates: CloseViewGates = arbiter;
        const before = getState();
        const target = instanceOf(before.viewInstances, viewInstanceId);
        if (target && instancesOfDoc(before.viewInstances, target.docId).length === 1) {
          const tab = before.tabs.find((item) => item.docId === target.docId);
          if (tab?.dirty && tab.mode === 'live' &&
              !gates.isSaving(target.docId) && !gates.isModeSwitching() &&
              !gates.isDocClosing(target.docId) && !gates.isInstanceClosing(viewInstanceId)) {
            const expectedLifecycle = docLifecycleOf(before, target.docId);
            const saved = await saveBeforeClose({
              docId: target.docId,
              expectedLifecycle,
              getState,
              confirm: () => window.confirm('该文件有未保存修改。确定后将先保存到磁盘，再关闭；取消会保留文档和草稿。'),
              save: () => this.saveTab(target.docId),
            });
            if (saved === 'dismissed') return { status: 'dismissed', errorCode: null };
            if (saved !== 'saved') {
              const errorCode = saved === 'stale' ? 'ERR_DOC_REOPENED' : 'ERR_SAVE_NOT_COMMITTED';
              dispatch({
                type: 'NOTICE',
                message: saved === 'stale'
                  ? '文档状态已变化，已取消关闭（草稿已保留）'
                  : '保存未成功，文档仍保持打开，草稿已保留',
              });
              return { status: 'blocked', errorCode };
            }
          }
        }
        const outcome = await closeViewInOrder(
          {
            getState: () => stateRef.current,
            gates,
            confirmDiscard: () => window.confirm('该视图有未保存的演示修改，仍要关闭吗？'),
            closeInstance: (id) => instanceActions.closeInstance(id),
            closeDocument: (id, lifecycle) => closeDocumentFlow(id, lifecycle),
          },
          viewInstanceId,
        );

        if (outcome.status === 'blocked' || outcome.status === 'failed') {
          if (outcome.scope === 'instance') {
            dispatch({
              type: 'NOTICE',
              message: `关闭视图失败：${closeErrorText(outcome.errorCode)}（标签已保留）`,
            });
          } else if (outcome.status === 'blocked') {
            dispatch({
              type: 'NOTICE',
              message: `关闭被拒绝：${closeErrorText(outcome.errorCode)}（草稿已保留）`,
            });
          } else {
            dispatch({
              type: 'NOTICE',
              message: `关闭失败：${outcome.errorCode ?? '未知原因'}（标签已保留）`,
            });
          }
        }
        return { status: outcome.status, errorCode: outcome.errorCode };
      },

      moveGroupTab(move) {
        const current = getState();
        const instance = instanceOf(current.viewInstances, move.source.viewInstanceId);
        if (instance === null || arbiter.isModeSwitching() || arbiter.isDocClosing(instance.docId) ||
            arbiter.isInstanceClosing(instance.viewInstanceId) ||
            (instance.hostViewId !== null && arbiter.isReleased(instance.hostViewId)) ||
            applyGroupTabMove(current, move) === current) return false;
        restorer.noteInteraction();
        dispatch({ type: 'MOVE_GROUP_TAB', ...move });
        return true;
      },

      /**
       * 组内标签激活（R4-01 / B 项）：聚焦 → 激活本组实例 → pending 时补绑。
       *
       * 判定与编排都在 `group-tabs.ts`（纯 TS，可确定性测试），这里只转发并给用户
       * 一句可读的提示。绑定失败时**标签仍然保留**、活动实例也已经切过去——
       * 内容可见、只是暂时发不出编辑请求，这正是"不许假装绑定成功"的形态。
       */
      async activateView(viewInstanceId: string) {
        restorer.noteInteraction();
        const outcome = await activateInstanceInGroup(activationDeps(), viewInstanceId);
        if (outcome.status === 'rejected' || outcome.status === 'failed') {
          dispatch({
            type: 'NOTICE',
            message: `无法切换到该标签：${outcome.errorCode ?? '未知原因'}（标签已保留）`,
          });
        }
        return { status: outcome.status, errorCode: outcome.errorCode };
      },

      /**
       * 「已打开文档」→ 放进当前聚焦组（R4-01 / E 项）。
       *
       * 同一份文档可能在休眠组里、也可能连实例都没有（`keepRecord` 保留的脏草稿）。
       * 两条路都走生产动作：前者只是切活动实例，后者真的建实例（Live 下开一个属于
       * 这一格的 Host View）。**任何情况下都不删除还没有实例的文档记录。**
       */
      async activateDocument(docId: string) {
        restorer.noteInteraction();
        const groupId = stateRef.current.focusedGroupId;
        const outcome = await activateDocumentInGroup(activationDeps(), docId, groupId);
        if (outcome.status === 'rejected' || outcome.status === 'failed') {
          dispatch({
            type: 'NOTICE',
            message: `无法在聚焦窗格放入该文档：${outcome.errorCode ?? '未知原因'}`,
          });
        }
        return { status: outcome.status, errorCode: outcome.errorCode };
      },

      async switchMode(mode: ClientMode) {
        if (mode === stateRef.current.mode) return;
        /**
         * 本次切换**自己的**业务票据与**真实加载结果**（DR02 / DR04 §7.1–§7.2）。
         *
         * 两者都活在这个函数的作用域里：票据在"租约到手"那一刻领取（`onLease`），
         * 加载结果在 `commit()` 里由那次 `loadWorkspace` 的返回值写入。
         * 因此 `afterModeSwitch` 拿到的永远是**这次切换**的归属与**这次**的加载结论，
         * 绝不会在事后重新捕获当前归属来顶替它。
         */
        let modeTicket: BusinessTicket | null = null;
        let modeLoad: ModeSwitchLoad = {
          committed: false,
          epoch: null,
          loaded: false,
          cancelled: false,
        };
        /*
         * 切换的**事务编排**在 `mode-switch.ts`（纯 TS，可确定性测试）：
         * 前置检查 → 同步立租约 → 逐格归还 Host View（期间编辑/保存被仲裁）→
         * 只有全部归还成功才提交 `SET_MODE`。中止时草稿、队列、实例全部保留。
         */
        let outcome: Awaited<ReturnType<typeof switchModeInTransaction>>;
        try {
          outcome = await switchModeInTransaction(
            {
              arbiter,
              getState: () => stateRef.current,
              dispatch,
              closeView: (sessionId, viewId) => clientFor('live').closeDocument(sessionId, viewId),
              rescheduleDrafts: async (docIds) => {
                /*
                 * 中止后把脏草稿重新排进队列：中止期间 `editDoc` 只更新缓冲不排队列
                 * （避免在拆除窗口里新建 Host View），这里补上，输入才不会停在本地。
                 *
                 * R4 / B：调用时租约已经解除（见 `mode-switch.ts`），因此这里补绑能真的
                 * 拿到 Host View。等首次同步的结论再返回，让"中止即恢复"不是一句空话；
                 * 同步失败也不会被当成成功——草稿仍是脏的，保存会重新尝试。
                 */
                for (const id of docIds) {
                  const tab = tabOf(id);
                  if (!tab || tab.mode !== 'live' || !tab.sessionId || !tab.dirty) continue;
                  const queue = queueFor(id, tab.sessionId, tab.projectId);
                  if (queue.retry) queue.retry(tab.buffer);
                  else queue.schedule(tab.buffer);
                  await queue.flush();
                }
              },
              onLease: () => {
                // 用户一旦要求切换，所有在途加载立即失效：连"收回服务端视图"的等待期间
                // 回来的结果也不属于新工作区（S11-C-R2）
                loadEpoch.current.cancel();
                treeLoader.current.invalidateAll();
                /**
                 * TASK-3E-4 §11.1：**租约阶段**就作废可信成员证据。
                 *
                 * 不能等模式最终提交才失效：从租约到提交之间要逐个归还 Host View，
                 * 这期间界面还在旧工作区、成员集合却可能已经在变化（另一个窗口在改），
                 * 一次自动保存就会拿它去裁剪标记。
                 *
                 * 票据在作废之后领取（桥接层内部先 `invalidate` 再 `beginOperation`）：
                 * 它代表"这一代切换"，代次已经推进过。
                 */
                modeTicket = verificationBridge.beginModeSwitch();
              },
              commit: async () => {
                queues.current.clear();
                arbiter.reset();
                // 先同步模式，再派发：在途的打开/读取响应据此判定"已不属于当前工作区"
                modeRef.current = mode;
                opener.reset();
                restorer.noteInteraction();
                gate.adopt();
                /**
                 * 切走就是换一份工作区身份（R2-01）：上一次移除留下的"身份待同步"到此为止。
                 * 这里只放开写入资格，**不**动摘要——新摘要由接下来的连接/加载写入，
                 * 旧身份不会被一次切换"恢复"回来。
                 */
                gate.releaseIdentity();
                dispatch({ type: 'SET_MODE', mode });
                // 旧工作区的"加载中"标记不属于新工作区，在切换点收掉（加载链因取消不会
                // 再在 finally 里派发它）
                if (mode !== 'live') dispatch({ type: 'SET_LOADING_RESOURCES', loading: false });
              if (mode === 'live') {
                /**
                 * 本次切换**实际领取**到的代次必须在**任何 await 之前**固定下来（F03 §6.1），
                 * 并且在同一个同步拍里**登记成这次事务的合法阶段**（R3-01）。
                 *
                 * `openModeSwitchStage` 是生产函数（与 Suite 136 用的是同一份实现）：
                 * `start()` 之后立刻记录 epoch，`finish()` 只认这一个值。加载回来之后再读
                 * 一次 `current()` 是错的——那期间外部（新连接 / 另一次切换）可能又推进了
                 * 一代，旧写法会把别人的代次当成自己的归属。
                 *
                 * `claim` 让"这一代属于我"变成一个**登记事实**，而不是"数值恰好相邻"。
                 * 不登记就取得不了资格：结算时 `record.stages` 里没有它 → `not-current`。
                 */
                const stage = openModeSwitchStage(loadEpoch.current, {
                  claim: (epoch) => verificationBridge.claimModeStage(modeTicket, epoch),
                });
                /*
                 * §7.2：**必须**真实读取返回值。`outcome.status === 'switched'`
                 * 只说明 Host View 都归还成功了，它与"工作区数据有没有加载出来"
                 * 是两件事：加载失败 / 被取消时界面上的成员集合还是旧的，
                 * 此刻建立证据就是在给旧结构盖章。
                 */
                const loaded = await loadWorkspace({
                  getState: () => stateRef.current,
                  dispatch,
                  clientFor: (target) => (target === 'live' ? liveClient : demoClient),
                  isCancelled: stage.cancelled,
                  treeOwnership: treeLoader.current.ownership,
                });
                modeLoad = stage.finish(loaded !== null);
              } else {
                  modeLoad = { committed: true, epoch: null, loaded: false, cancelled: false };
                }
              },
            },
            mode,
          );
        } catch (error) {
          /*
           * 事务抛异常（例如 `commit()` 里的加载崩了）：业务票据必须释放，否则它会
           * 永久占着"在途"，之后**每一次**核验都被判 `operation-pending`（F03 §6.4）。
           * 这里**不**顺手核验：异常终态下我们无法证明成员集合是新的。
           */
          void verificationBridge.afterModeSwitch(modeTicket, mode, 'failed', modeLoad);
          throw error;
        }

        if (outcome.notice !== null) {
          dispatch({ type: 'NOTICE', message: outcome.notice });
        }

        /**
         * TASK-3E-4-R1 §7：核验时机（规则全在桥接层，这里只转发）。
         *
         * - `blocked`（租约都没建立）：不失效、不发请求、不结算任何东西；
         * - 切到 Demo：没有 Host，绝不发 `/api/workspace/state`，只标注理由；
         * - 切到 Live：按**真实加载结果**决定——加载成功且未被取消才核验；
         * - 中止：旧证据在租约阶段就作废了，不能"恢复"回来；只有在本次事务仍归属
         *   当前工作区、且没有未收敛条件时，才做一次**新的**核验来恢复活性。
         * 核验结论不改变切换结果：失败只是让证据保持 unknown。
         */
        void verificationBridge.afterModeSwitch(modeTicket, mode, outcome.status, modeLoad);
      },

      async reloadResources(projectId?: string) {
        // 刷新只作废**目标项目**的层请求：其它项目正在展开的目录照常完成（R1-02）。
        // Legacy 的层表键是 ''，与 loadWorkspace / refreshProject 的目标约定一致。
        const target =
          stateRef.current.workspaceMode === 'multi'
            ? (projectId ?? stateRef.current.activeProjectId ?? '')
            : '';
        treeLoader.current.invalidateProject(target);
        // 编排（文件树 + 已打开文档 + 生命周期判定）都在 refresh-project.ts：
        // 这里只注入宿主依赖，保证测试驱动的是生产同一条链路（UX-01A-R1）
        await refreshProject(
          {
            getState: () => stateRef.current,
            getMode: () => modeRef.current,
            dispatch,
            clientFor,
            refreshOpenTabs: (target) => opener.refreshOpenTabs(target),
            loadToken: () => loadEpoch.current.current(),
            isTokenCurrent: (token) => loadEpoch.current.isCurrent(token),
            treeOwnership: treeLoader.current.ownership,
          },
          projectId,
        );
      },

      async switchProject(projectId: string) {
        const project = stateRef.current.projects.find((item) => item.projectId === projectId);
        if (!project) return;
        // 只改活动项目：不清空标签、不清队列、不丢草稿（G2-05/G2-07）
        restorer.noteInteraction();
        dispatch({ type: 'SET_ACTIVE_PROJECT', projectId });
        if (project.status !== 'READY') {
          dispatch({
            type: 'NOTICE',
            message: `项目 ${project.name} 不可用${project.reason ? `（${project.reason}）` : ''}：既有标签与草稿仍保留`,
          });
          return;
        }
        if ((stateRef.current.resourcesByProject[projectId] ?? []).length === 0) {
          await loadProjectResources(loadDeps, projectId);
        }
        dispatch({ type: 'NOTICE', message: `已切换到项目 ${project.name}` });
      },

      async fetchDiskVersion(docId: string) {
        const tab = tabOf(docId);
        if (!tab || tab.mode !== 'live' || !tab.sessionId) {
          return { ok: false as const, errorCode: 'ERR_DOCUMENT_NOT_FOUND' };
        }
        const viewId = await resolveViewId(docId);
        if (viewId === null) {
          return { ok: false as const, errorCode: 'ERR_VIEW_NOT_BOUND', message: '该文档没有可用的视图' };
        }
        try {
          const disk = await clientFor('live').readDisk(tab.sessionId, viewId);
          if (disk.status !== 'APPLIED') {
            return { ok: false as const, errorCode: disk.errorCode ?? null, message: disk.message };
          }
          return { ok: true as const, content: disk.content, contentVersion: disk.contentVersion };
        } catch {
          return { ok: false as const, errorCode: 'ERR_STORAGE_IO' };
        }
      },

      async copyDraft(docId: string) {
        const tab = tabOf(docId);
        if (!tab) return false;
        const copied = await copyText(tab.buffer);
        const backedUp = backupDraftLocally(tab.projectId, tab.path, tab.buffer);
        dispatch({
          type: 'NOTICE',
          message: copied
            ? '草稿已复制到剪贴板'
            : backedUp
              ? '剪贴板不可用：草稿已备份到本标签页（ws:draft-backup）'
              : '剪贴板不可用，且备份失败：请手动复制草稿',
        });
        return copied;
      },

      async reloadFromDisk(docId: string) {
        const tab = tabOf(docId);
        if (!tab || tab.mode !== 'live') return false;
        if (!tab.sessionId) {
          dispatch({ type: 'NOTICE', message: '缺少会话信息，无法重新加载' });
          return false;
        }
        if (isSaving(docId)) {
          dispatch({ type: 'NOTICE', message: '当前文档正在保存/重载中，请稍候' });
          return false;
        }
        if (arbiter.isDocClosing(docId) || arbiter.isModeSwitching()) {
          // 与保存/关闭使用同一套仲裁（R3 / C8）：拆除期间不读盘、不覆盖草稿
          dispatch({ type: 'NOTICE', message: '该文档正在关闭或切换模式，暂时不能重新加载（草稿已保留）' });
          return false;
        }

        // 明确确认：默认取消，只有用户点「确定」才丢弃草稿
        const confirmed = window.confirm(
          '将用磁盘上的最新内容覆盖当前草稿，未保存的修改会丢失。\n\n建议先点「复制草稿」。确定继续？',
        );
        if (!confirmed) {
          dispatch({ type: 'NOTICE', message: '已取消重新加载：草稿保持不变' });
          return false;
        }

        if (!arbiter.beginSave(docId)) {
          dispatch({ type: 'NOTICE', message: '该文档正在执行其它操作，暂时不能重新加载（草稿已保留）' });
          return false;
        }
        dispatch({ type: 'TAB_PATCH', docId, patch: { saving: true } });
        try {
          /*
           * 先让在途编辑落定，避免重载后又被旧缓冲覆盖。
           * R3 / A 项：这条 `flush` 的结论也不能吞——同步失败时重载会把**未同步**
           * 的草稿换成磁盘内容，用户的输入就真的没了。
           */
          const settled = await settleEditsBeforeClose(
            queues.current.get(docId),
            () => tabOf(docId)?.buffer ?? tab.buffer,
          );
          if (!settled.ok) {
            dispatch({
              type: 'NOTICE',
              message: '编辑尚未同步到 Core，已取消重新加载（草稿已保留）',
            });
            return false;
          }
          const draft = tabOf(docId)?.buffer ?? tab.buffer;
          const sessionId = tab.sessionId;
          // 重载是**文档级**操作：用属于这个会话的、**当前仍绑定**的 Host View
          const viewId = await resolveViewId(docId);
          if (!viewId) {
            dispatch({ type: 'NOTICE', message: '缺少会话视图，无法重新加载（草稿仍保留）' });
            return false;
          }

          // F03：先备份，再重载；两种备份都失败时不发起重载（草稿原样保留）
          const backup = await backupDraftBeforeReload(draft, {
            saveLocal: (content) => backupDraftLocally(tab.projectId, tab.path, content),
            copy: (content) => copyText(content),
            reload: async () => {
              const outcome = await clientFor('live').reloadDocument(sessionId, viewId);
              if (outcome.status !== 'APPLIED' || !outcome.document) {
                dispatch({
                  type: 'NOTICE',
                  message: `重新加载失败：${outcome.errorCode ?? '未知错误'}（草稿仍保留）`,
                });
                return false;
              }
              const doc = outcome.document;
              // 缓冲已被磁盘内容替换：这条队列代表的草稿不再存在，显式丢弃
              queues.current.drop(docId);
              dispatch({
                type: 'TAB_PATCH',
                docId,
                patch: {
                  buffer: doc.content,
                  baseVersion: doc.baseVersion,
                  revision: doc.revision,
                  dirty: false,
                  documentState: doc.documentState,
                  errorCode: null,
                  lastStatus: null,
                },
              });
              return true;
            },
          });

          if (!backup.ok) {
            dispatch({
              type: 'NOTICE',
              message: '草稿备份失败（剪贴板与本标签页都不可用）：请先手动复制草稿，再重新加载',
            });
            return false;
          }
          if (!backup.reloaded) return false;

          dispatch({
            type: 'NOTICE',
            message: backup.clipboard
              ? '已从磁盘重新加载（旧草稿已复制到剪贴板）'
              : '已从磁盘重新加载（旧草稿已备份到本标签页）',
          });
          return true;
        } catch {
          dispatch({ type: 'NOTICE', message: '重新加载失败（网络异常），草稿仍保留' });
          return false;
        } finally {
          unlocked(docId);
        }
      },
    };
  }, [addProject, dispatch, demoClient, gate, liveClient, opener, removeAction, restorer, storage, store, verificationBridge, wiring, sideDock]);

  /**
   * **开发/测试专用**的窄范围调用入口（R2 / E7）。
   *
   * 组内标签的关闭入口在 `GroupTabStrip`（每个视图组自己的标签栏，`×` 调
   * `actions.closeView(viewInstanceId)`）；整份文档的关闭在「已打开文档」里。要把"关闭
   * 一格期间的编辑仲裁"在**真实浏览器**里验出来，仍需这个能调用**真实** `closeView` 的入口。
   *
   * 三条约束：
   * 1. 只做转发，不复制任何关闭实现——它就是生产动作本身；
   * 2. 不伪造 Host 响应：走的是真实 `/api/close`；
   * 3. `import.meta.env.DEV` 在生产构建里是常量 false，因此这段代码不会进入产物。
   *
   * 它**不是**用户操作入口：`GroupTabStrip` 的 `×` 直接调用同一个 `actions.closeView`。
   */
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    const target = window as unknown as {
      __wsCloseView?: (viewInstanceId: string) => Promise<unknown>;
      __wsOpenViewInGroup?: (docId: string, groupId: string) => Promise<unknown>;
    };
    target.__wsCloseView = (viewInstanceId: string) => actions.closeView(viewInstanceId);
    /*
     * 为同一份文档在**另一个窗格**里再开一个真实 Host View。
     *
     * 目前只有恢复流程会调用 `openViewInGroup`（用户点「左右分屏」只会得到一格
     * pending 实例，没有自己的 View）。E5 要验"关一格期间在另一格编辑"，就必须
     * 先有第二个真实绑定；这里同样只做转发，走的是生产的 `openViewInGroup`。
     */
    target.__wsOpenViewInGroup = (docId: string, groupId: string) =>
      wiring.openViewInGroup(docId, groupId);
    return () => {
      delete target.__wsCloseView;
      delete target.__wsOpenViewInGroup;
    };
  }, [actions, wiring]);

  return (
    <DocumentActionsContext.Provider value={actions}>{children}</DocumentActionsContext.Provider>
  );
}

export function useDocumentActions(): DocumentActions {
  const value = useContext(DocumentActionsContext);
  if (!value) throw new Error('useDocumentActions 必须在 DocumentActionsProvider 内使用');
  return value;
}
