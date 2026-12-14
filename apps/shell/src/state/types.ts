import type { GroupTabMove } from './group-tab-move.ts';
import type {PaneResourceState} from '../resource-views/pane-resource-state.ts';
/** 工作台状态模型（S9-A / S9-B / G2）。布局与缓冲属于 UI；会话与版本以 Core 为准。 */
import type { ProjectSummary, TrashEntryDto, TreeEntry, WorkspaceMode } from '../client/client-api.ts';
import type { TreeLevels } from '../components/tree-model.ts';
import type { LayoutOrientation, LayoutTree } from './layout-tree.ts';
import type { ViewGroups } from './workspace-view-groups.ts';
import type { ViewInstances } from './workspace-view-instances.ts';

/**
 * 新 Pane 落在 split 的第一个还是第二个子位。
 *
 * 与 `layout-tree.ts` 的 `SplitPaneInput.position` 同义（那里是内联联合类型）；
 * 这里单独命名是为了让 action 与计划模块共用一处定义，不必各自重复字面量。
 */
export type SplitPosition = 'first' | 'second';

export type ViewMode = 'editor' | 'preview';
export type LayoutMode = 'single' | 'vertical';
export type PaneId = 'primary' | 'secondary';
export type AuxTab = 'ai' | 'tasks' | 'diagnostics';
/**
 * 一级导航。`trash` 是回收区（UX-02C-03-P2-02）：
 *
 * 它和 `projects` 共用**同一个项目上下文**（`activeProjectId`），因此切换项目时
 * 回收区跟着换数据；切到 Demo/Live 时整块按模式重新判定，不沿用旧项目的记录。
 */
export type CoreNavKey = 'projects' | 'plugins' | 'trash' | 'diagnostics';
export type PluginNavKey = `plugin:${string}:${string}`;
export type NavKey = CoreNavKey | PluginNavKey;

/**
 * 资源与文档只描述**事实**（是目录/是文件/是链接、扩展名），
 * 不描述「用哪个插件渲染」。查看器由能力注册表按扩展名解析（S10-A）。
 *
 * UX-02B-TREE：`link` 是"显示但不可用"的叶子——不可展开、不可打开、不可预览，
 * 目的是让符号链接/重解析点可见，同时不跟随它们越过项目根。
 */
export type ResourceEntryKind = 'folder' | 'file' | 'link';

/** demo：内置演示数据，绝不写盘；live：经 localhost API 读写真实文件。 */
export type ClientMode = 'demo' | 'live';

export interface ResourceNodeState {
  id: string;
  name: string;
  kind: ResourceEntryKind;
  /** 文件扩展名（小写含点）；目录为空。能力注册表据此选择查看器。 */
  extension?: string;
  path?: string;
  children?: ResourceNodeState[];
  /**
   * 该行**自身**有隐藏记录（UX-02C-03-P1）。
   *
   * 只有"显示隐藏项"打开时才会出现；它是展示状态，不是权限状态：
   * 隐藏的文件照样能打开、能保存（已打开的标签完全不受影响）。
   */
  hidden?: boolean;
  /** 自身没有记录，但上级目录被隐藏：值是那个上级的相对路径。 */
  hiddenBy?: string;
  /**
   * 资源展示元数据（UX-02C-04）：标注名 / 标签 / 行颜色。
   *
   * 只是**展示**：它不影响真实名称、扩展名、打开/保存/移动等任何真实操作。
   * 缺省 = 没有标注（Host 不会下发空对象）。
   */
  meta?: {
    alias?: string;
    tags: string[];
    color?: string;
  };
  /**
   * 资源锚（UX-02C-04-R1）：这一行**此刻**是哪个对象的不透明凭据。
   *
   * 标注对话框打开时记下它，提交时随请求带回；Host 与自己核验的身份比对不一致
   * 就拒绝写入。客户端不解析它，也不据此做任何授权或身份判断。
   */
  anchor?: string;
}

export type SaveUiStatus = 'COMMITTED' | 'CONFLICT' | 'FAILED' | 'UNKNOWN' | 'DEMO' | null;

/**
 * 已打开文档的**唯一权威状态**（= 一条共享 DocumentSession）。
 *
 * `buffer` 是编辑器的即时草稿；`sessionId/baseVersion/revision/documentState`
 * 是 Core 的权威状态（live 模式下由服务端返回，UI 不得自行推断）。
 *
 * **B3 起 `tabs` 是"文档记录"，不是"视图实例"**：同一份文档被两个窗格同时显示时，
 * 这里仍然只有一条，而 `viewInstances` 里有两条。`viewId` 是兼容投影——该文档
 * **最初打开**时那个 Host View；文档级操作（编辑 / 保存 / 读盘 / 重载）只需要一个
 * 属于这个会话的有效 View，因此可以用它，也可以走 `hostViewIdForDoc` 选一个实例的。
 *
 * 关闭视图**绝不能**用它：一份文档可能有多个 Host View，关掉哪一个属于实例的事。
 */
export interface DocTab {
  docId: string;
  /**
   * 所属项目（G2-06）。Multi 必填；Legacy / Demo 为 null。
   * 所有会话操作都以它为准，**不得**通过拆分 docId 反推项目。
   */
  projectId: string | null;
  path: string;
  title: string;
  /** 文件扩展名；决定预览用哪个查看器能力，而不是写死格式分支。 */
  extension: string;
  buffer: string;
  dirty: boolean;
  mode: ClientMode;
  sessionId: string | null;
  viewId: string | null;
  baseVersion: string | null;
  revision: number;
  /** CLEAN | EDITING_DIRTY | SAVING | CONFLICT | FAILED | OUTCOME_UNKNOWN（demo 为 DEMO） */
  documentState: string;
  saving: boolean;
  /** 最近一次保存的服务端结论，用于明确反馈；null 表示本次会话还没保存过。 */
  lastStatus: SaveUiStatus;
  errorCode: string | null;
}

export interface PaneState {
  docId: string | null;
  mode: ViewMode;
}

/**
 * 一个**没能释放掉**的 Host View（UI-F03-B3-R1）。
 *
 * 典型的三种来源：
 *
 * - 打开请求回来时，文档已被关闭/重开（`ownership-lost`）——响应建出来的 View
 *   既不能绑定也不能悄悄扔掉；
 * - 响应的会话与发起时会话不一致（`session-mismatch`）——它属于另一条会话；
 * - 释放请求本身失败或被 Host 拒绝（`close-failed` / `legacy-close-tab`）——
 *   被拒绝通常意味着"最后一个脏视图"，删掉记录等于丢失唯一线索。
 *
 * 它只是一条**待办**：不参与渲染、不参与授权，也不允许与任何实例引用同一个
 * `hostViewId`（`viewLifecycleReport` 会把这种重叠报成错误）。
 */
export interface OrphanViewState {
  readonly hostViewId: string;
  readonly sessionId: string;
  readonly docId: string;
  readonly mode: ClientMode;
  /** 为什么会成为待清理项。 */
  readonly reason: string;
  readonly errorCode: string | null;
}

/**
 * 可恢复的界面局部（S11-C 阶段 A）。
 *
 * 全部字段都与"会话/文件"无关：即使没有连上 Host、或工作区身份不匹配，
 * 套用这些字段也是安全的。定义放在这里（而不是持久化模块里），
 * 是为了让 reducer 不依赖存储层，避免循环引用。
 */
export interface WorkspaceUiSnapshot {
  navCollapsed: boolean;
  navKey: NavKey;
  treeCollapsed: boolean;
  auxCollapsed: boolean;
  auxTab: AuxTab;
  layout: LayoutMode;
  splitRatio: number;
  focusedPane: PaneId;
}

/**
 * 某个项目的回收区视图状态（UX-02C-03-P2-02）。
 *
 * 按项目分桶存放：项目 A 的记录永远不会被渲染在项目 B 的入口下。
 * `loaded=false` 表示"还没成功读过"——与"回收区是空的"必须区分：
 * 前者要显示"加载中/重试"，后者才能说"没有可恢复的文件"。
 */
/**
 * 回收记录的**终态**（UX-02C-03-P2-02-R1）。
 *
 * 只有这些状态代表"这件事已经有结论，不需要再等"：
 * `pending` / `stored` / `restoring` 都还可能是"没做完"，拿它们当结论就会
 * 把一条还能再动的记录重新开放成可恢复。
 *
 * 用 `Set<string>` 而不是字面量元组：这里只做"是不是终态"的判定，
 * 不需要把七态的类型关系再引入一层。
 */
export const TRASH_TERMINAL_STATES: ReadonlySet<string> = new Set([
  'restored',
  'aborted',
  'conflicted',
  'missing',
]);

export interface TrashProjectState {  readonly entries: readonly TrashEntryDto[];
  readonly count: number;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  /**
   * 正在恢复的 `opId`（可以同时有多条：不同文件互不阻塞）。
   *
   * 用集合而不是单个 `busyOpId`：控制器本来就按 opId 分键单飞，状态层只能比它更宽，
   * 不能比它更窄——否则并发恢复两个文件时，先完成的那个会把另一个的在途状态抹掉。
   */
  readonly busyOpIds: readonly string[];
  /**
   * 每条在途恢复**属于哪个工作区身份**（`opId → 身份键`，UX-02C-03-P2-02-R1.2）。
   *
   * 只有发起这次恢复的那个身份才有资格结束它：A 的旧请求在切到 B（甚至 A→B→A）之后
   * 才回来时，`finally` 里的 `TRASH_BUSY(busy=false)` 带的还是 A 的身份，
   * 与这里存的键不相等，于是被丢弃——B 的同名在途标记不会被别人顺手清掉。
   * 键的定义与编排层的 `identityKeyOf` 完全一致（mode + workspaceMode + workspaceKey + epoch）。
   */
  readonly busyOwners: Record<string, string>;
  /**
   * 结果未确认、核对完成前**禁止再次操作**的 `opId`。
   *
   * 与 `busyOpIds` 分开：在途是"请求还没回来"，这里是"请求回来了但结论不可用"
   * （UNKNOWN，或 APPLIED 之后列表刷新失败/记录不在终态）。两者的界面用语不同，
   * 但都必须让恢复按钮保持禁用——重复恢复会真的再动一次磁盘。
   */
  readonly unconfirmedOpIds: readonly string[];
}

export interface WorkspaceState {
  navCollapsed: boolean;
  navKey: NavKey;
  treeCollapsed: boolean;
  /** 文件树展开状态：目录路径 → 是否展开。 */
  expanded: Record<string, boolean>;
  selectedPath: string | null;
  /**
   * 全局文档记录（共享 DocumentSession）：每个文档**一份**缓冲、一份会话、一份版本。
   *
   * B3 起它不再承担"视图"职责：同一份文档出现在两个窗格里时，这里仍然只有一条，
   * 视图身份与 Host viewId 在 `viewInstances` 里。
   */
  tabs: DocTab[];
  /**
   * **视图实例表**（UI-F03-B3）：`viewInstanceId → { docId, groupId, hostViewId }`。
   *
   * 一个实例 = 界面上的一格。同一份文档可以由不同组的不同实例引用，它们共享同一条
   * `DocTab`（缓冲与会话），但各有自己的 Host View——关闭其中一格不会误伤另一格。
   * 未分组实例（`groupId: null`）表示"Host 里有这个 View，但还没被放进任何窗格"。
   */
  viewInstances: ViewInstances;
  /** Runtime-only read-only pane metadata; never a document or persisted bytes. */
  paneResources?: PaneResourceState;
  /** Temporary presentation only; never persisted or used as layout membership. */
  maximizedGroupId?: string|null;
  /**
   * **文档记录代次**（UI-F03-B3-R1）：`docId → 序号`，只增不减，记录被移除再创建就换号。
   *
   * 它回答的是 `docId` 与 `sessionId` 都回答不了的问题："这**还是**我发起请求时那条
   * 文档记录吗"。`docId` 会复用（关掉再打开同一个文件），demo / 测试里 `sessionId`
   * 也是确定值，于是"关闭后重开"与"一直开着"在身份上无法区分——迟到的响应就会
   * 绑到新记录上。序号不落盘、不序列化，只做进程内判定。
   */
  docLifecycle: Record<string, number>;
  /** 分配 `docLifecycle` 用的单调计数器（只在 reducer 内部推进）。 */
  docLifecycleSerial: number;
  /**
   * **已关闭的 Host View 身份**：这些 id 一旦退役就不再接受任何绑定。
   *
   * 为什么必须显式留着：`hostViewId` 是 Host 侧的字符串，关闭后可能被复用或伪造；
   * 兼容字段 `DocTab.viewId` 也可能保留着一个已关闭的值。没有这张表，
   * `claimHostViewId` 只看"当前有没有人占用"，一个已经死掉的 id 照样能被重新挂上，
   * 之后用它发 edit/save 就必然失败——而失败原因会指向一个看起来完全正常的视图。
   *
   * 有界：只保留最近 `MAX_RETIRED_VIEW_IDS` 个（同一进程内的关闭次数不会无限增长）。
   */
  retiredViewIds: readonly string[];
  /** 未能释放的 Host View（见 `OrphanViewState`）。 */
  orphanViews: readonly OrphanViewState[];
  /**
   * 旧 UI 的窗格投影：`primary` / `secondary` 两个兼容槽（UI-F03-B2 起是**派生值**）。
   *
   * 真相在 `viewGroups`：primary 槽 = `legacy-group:primary` 的活动文档与模式，
   * secondary 槽 = `legacy-group:secondary` 的。任何 action 都不许再直接写它，
   * 否则投影与组状态会分叉（`withViewGroupProjection` 是唯一的写入口）。
   */
  panes: Record<PaneId, PaneState>;
  /** 旧 UI 的焦点投影：由 `focusedGroupId` 反算，单视图恒为 primary。 */
  focusedPane: PaneId;
  /**
   * **视图组运行时状态**（UI-F03-B2，B3 改为持有视图实例身份）。
   *
   * `LayoutTree` 只决定"哪些组在什么位置"；每个组自己管：组内有哪些视图实例
   * （`viewInstanceIds`）、正在显示哪一格（`activeViewInstanceId`）、用源码还是预览
   * （`mode`）。文档本体（缓冲、会话、版本）仍然只有 `tabs` 里一份。
   *
   * 键集可以比可见组更大：单视图时 secondary 是**休眠组**，实例与模式原样保留。
   */
  viewGroups: ViewGroups;
  /**
   * 当前操作焦点所在的组。
   *
   * 必须始终是 `LayoutTree` 里真实存在的组（休眠组拿不到焦点）；
   * 投影函数会在结构变化后把它收敛回可见组。
   */
  focusedGroupId: string;
  /**
   * **布局结构的权威模型**（UI-F03-B1）。
   *
   * 它只描述"窗格怎么摆"：`pane` / `split`、方向、比例、以及每个视图组的身份
   * （`nodeId` / `groupId`）。**刻意不携带 `docId` / `sessionId` / 文件路径 / 编辑
   * 缓冲区**——"这个窗格里看的是哪份文档"属于 `panes`，两者必须保持独立：
   * 打开、关闭、切换文档不该改结构；分屏、合并、拖动比例不该改文档指向。
   *
   * 下面的 `layout` / `splitRatio` 是它给旧 UI 与 V1 持久化用的**兼容投影**，
   * 不是第二个真相来源：所有结构变更都在 reducer 里一次性原子完成，投影由树反算
   * （见 `workspace-reducer.ts` 的 `withLayoutProjection`）。
   */
  layoutTree: LayoutTree;
  /**
   * 旧 UI 的布局投影：`single` / `vertical`。
   *
   * **`vertical` 指的是"分隔条竖着"，也就是左右分屏**（`SplitWorkspace.tsx`
   * 的 `gridTemplateColumns`），对应新模型的 `orientation: 'horizontal'`。
   * 本轮只允许两种形状进入旧 UI：单 Pane，或两个 Pane 的单层左右分屏。
   */
  layout: LayoutMode;
  /** 左窗格占比（%），限制在 25–75，保证两侧都可读。由 `layoutTree` 的 ratio 反算。 */
  splitRatio: number;
  auxCollapsed: boolean;
  auxTab: AuxTab;
  /** 状态栏里的一行提示。 */
  notice: string;
  mode: ClientMode;
  /** live 模式下的服务端资源树；demo 模式继续使用内置演示树。 */
  resources: ResourceNodeState[];
  loadingResources: boolean;

  // ---- 多项目（G2-05）----
  /** 服务端运行模式；demo 恒为 legacy。仅 multi 使用下面的项目表。 */
  workspaceMode: WorkspaceMode;
  /**
   * Host 的工作区摘要（S11-C）。**只用于匹配本地恢复记录**，不是授权凭据；
   * demo 模式或旧版服务端为 null（此时不写记录、不恢复文件标签）。
   */
  workspaceKey: string | null;
  /** 服务端返回的项目列表（含 UNAVAILABLE 与原因）；绝对不含本机路径。 */
  projects: ProjectSummary[];
  /** 当前操作焦点所在项目；切换它**不得**影响 tabs / 队列 / 草稿。 */
  activeProjectId: string | null;
  /** 每个项目独立的资源树 / 展开状态 / 选中项 / 加载状态。 */
  resourcesByProject: Record<string, ResourceNodeState[]>;
  /**
   * UX-02B-TREE：逐层文件树的**权威缓存**，按项目隔离。
   * 键 `''` 是 Legacy / Demo 的单根。
   * `resourcesByProject` / `resources` 是它的派生视图，只为兼容既有恢复链路与测试保留。
   */
  treeByProject: Record<string, TreeLevels>;
  expandedByProject: Record<string, Record<string, boolean>>;
  selectedByProject: Record<string, string | null>;
  loadingByProject: Record<string, boolean>;
  /**
   * 是否在文件树里显示隐藏项（UX-02C-03-P1）。
   *
   * 这是**视图开关**，不是持久化配置：它决定下一次 `/api/tree` 是否带
   * `includeHidden=1`。隐藏记录本身在 Host 的工作区配置里，与它无关。
   */
  showHidden: boolean;
  /**
   * 每个项目的回收区（UX-02C-03-P2-02）。键是 `projectId`。
   *
   * 只存**Host 明确返回**的记录；任何写入都必须先通过编排层的归属核对，
   * 迟到的响应不得落到这里。
   */
  trashByProject: Record<string, TrashProjectState>;
}

export type ResourcePaneCommitAction = {type:'RESOURCE_PANE_COMMIT';resources:PaneResourceState;focusGroupId?:string;split?:{groupId:string;orientation:LayoutOrientation;position:SplitPosition;newPaneNodeId:string;newSplitNodeId:string;newGroupId:string}};

export type WorkspaceAction =
  | { type: 'TOGGLE_NAV' }
  | { type: 'SET_NAV_KEY'; key: NavKey }
  | { type: 'TOGGLE_TREE' }
  | { type: 'TOGGLE_AUX' }
  | { type: 'RESTORE_SIDE_DOCK_COLLAPSED'; collapsed: boolean }
  | { type: 'SET_AUX_TAB'; tab: AuxTab }
  | { type: 'TOGGLE_NODE'; path: string }
  | { type: 'SET_MODE'; mode: ClientMode }
  | { type: 'SET_RESOURCES'; nodes: ResourceNodeState[] }
  | { type: 'SET_LOADING_RESOURCES'; loading: boolean }
  | { type: 'SET_WORKSPACE_MODE'; workspaceMode: WorkspaceMode }
  | { type: 'SET_WORKSPACE_KEY'; workspaceKey: string | null }
  /**
   * 套用持久化的界面局部（S11-C 阶段 A）。**不碰 tabs / panes / 会话 / 项目表**，
   * 因此可以在"只恢复界面"的降级路径里安全使用。
   */
  | { type: 'HYDRATE_UI'; ui: WorkspaceUiSnapshot; expandedByProject?: Record<string, Record<string, boolean>> }
  /**
   * 把某个窗格指向一个**已经存在**的标签（S11-C 恢复窗格用）。
   * 与 ACTIVATE_TAB 的区别：可以指定非焦点窗格，且 docId 不存在时整体忽略。
   */
  | { type: 'SET_PANE_TAB'; pane: PaneId; docId: string | null; mode?: ViewMode }
  | { type: 'SET_PROJECTS'; projects: ProjectSummary[] }
  /**
   * 单个项目的摘要被 Host 改写（当前只有「重命名显示名称」，UX-02B-04A）。
   *
   * 只替换这一个元素的**值**：`treeByProject` / 标签 / 草稿 / `activeProjectId`
   * 全部保持原引用，因此重命名既不会让树重新加载，也不会让展开状态回到默认。
   */
  | { type: 'PROJECT_RENAMED'; project: ProjectSummary }
  /**
   * 项目已从工作区移除（UX-02B-04B，Host 明确撤销后）。
   *
   * 从项目列表移除，并**清空该项目的全部树缓存**（层表 / 展开 / 选中 / 加载标记），
   * 防止迟到的目录请求用旧层表重新长出已移除项目的行。其它项目、标签与草稿
   * 一律不动（移除只解除注册与授权，不删除磁盘文件）。
   */
  | { type: 'PROJECT_REMOVED'; projectId: string }
  | { type: 'SET_ACTIVE_PROJECT'; projectId: string }
  | { type: 'SET_PROJECT_RESOURCES'; projectId: string; nodes: ResourceNodeState[] }
  | { type: 'SET_PROJECT_LOADING'; projectId: string; loading: boolean }
  /**
   * UX-02B-TREE：开始加载某一层。`append=true` 表示继续加载下一页，
   * 已加载条目必须保留（否则用户会看到树突然清空）。
   */
  | { type: 'TREE_LEVEL_BEGIN'; projectId: string; dir: string; append: boolean }
  /** 合并一页结果，并重建该项目/单根的派生树视图。 */
  | {
      type: 'TREE_LEVEL_PAGE';
      projectId: string;
      dir: string;
      entries: readonly TreeEntry[];
      cursor: string | null;
      nextCursor: string | null;
      total: number;
      /** 本轮分页的目录快照标识（可选，兼容旧版响应与既有夹具）。 */
      snapshot?: string | null;
      /**
       * 本层隐藏条目数（UX-02C-03-P1-R1）。
       *
       * 语义是**这一层**（服务端在过滤前统计），不是全项目；调用方按层累计时必须
       * 如实说明"已加载目录层合计"。`undefined` 表示"本次响应没有该字段"（旧版
       * 服务端），与真实的 `0` 必须区别处理：缺失时保留上一次已知值。
       */
      hiddenCount?: number;
      /**
       * 项目根展示项的元数据（UX-02C-04）：只有根层会带。
       *
       * 根不是磁盘条目，因此它不在 `entries` 里；根行从这里取标注。
       */
      projectMeta?: {
        alias?: string;
        tags: string[];
        color?: string;
      };
      /** 项目根的资源锚（UX-02C-04-R1）：只有根层会带。 */
      projectAnchor?: string;
      /**
       * 本页条目的资源锚表（UX-02C-04-R1）：`relPath → 锚`。
       *
       * 单独一张表而不是条目字段：锚由对象身份派生，普通保存就会换 inode，
       * 放进条目会让"条目集合"随每次保存变化（契约 §4.4）。
       */
      anchors?: Readonly<Record<string, string>>;
      /**
       * 本层 Provider 的身份核验能力（UX-02C-05-R1.1）。
       *
       * `undefined` = 本次响应没声明（旧版服务端）：层表随后按 `unverified` 处理，
       * 绝不因为"这一页恰好都有锚"就推断出能力。
       */
      identitySupport?: 'supported' | 'unsupported';
    }
  /** 该层加载失败：保留已加载条目，UI 显示"重试"。 */
  | { type: 'TREE_LEVEL_ERROR'; projectId: string; dir: string; errorCode: string | null }
  /** 刷新：只作废这一个项目的层表，其他项目引用不变。 */
  | { type: 'TREE_RESET'; projectId: string }
  /**
   * 切换"显示隐藏项"（UX-02C-03-P1）。
   *
   * 只改视图开关；层表必须由调用方 `TREE_RESET` 后重新拉取——已加载的层里
   * 没有隐藏条目，留着就会出现"点了开关却什么都没变"。
   */
  | { type: 'SET_SHOW_HIDDEN'; value: boolean }
  /* ---- UX-02C-03-P2-02：回收区 ---- */
  /** 开始读取某个项目的回收区（保留已有条目，避免列表闪空）。 */
  | { type: 'TRASH_LOAD_BEGIN'; projectId: string }
  | { type: 'TRASH_LOADED'; projectId: string; entries: readonly TrashEntryDto[]; count: number }
  | { type: 'TRASH_LOAD_ERROR'; projectId: string; errorCode: string | null; message: string }
  /**
   * 单飞标记：只增删对应的 `opId`，不影响同一项目里别的在途恢复。
   *
   * `scope` 是发起这次恢复的工作区身份键：`busy=false` 只在键相等时生效，
   * 因此旧工作区（或旧代次）的 `finally` 无法清掉当前工作区的在途标记。
   */
  | { type: 'TRASH_BUSY'; projectId: string; opId: string; busy: boolean; scope: string }
  /** 结果未确认标记：`pending=true` 时该记录禁止再次操作。 */
  | { type: 'TRASH_UNCONFIRMED'; projectId: string; opId: string; pending: boolean }
  /**
   * 结构变更已由 Host 明确确认（UX-02C-02）：删掉旧路径下的层与展开/选择记录。
   * 只动这一个项目；层表重新加载由 DocumentActions 负责。
   */
  | {
      type: 'TREE_STRUCTURE_CHANGED';
      projectId: string;
      sourcePath: string;
      targetPath: string;
    }
  | { type: 'TOGGLE_PROJECT_NODE'; projectId: string; path: string }
  /** 幂等展开（UX-02C-01）：创建成功后把目标文件夹打开，重复调用不会把它折叠回去。 */
  | { type: 'EXPAND_PROJECT_NODE'; projectId: string; path: string }
  /** 幂等展开（Demo / Legacy 单根）。 */
  | { type: 'EXPAND_NODE'; path: string }
  | { type: 'SELECT_PROJECT_NODE'; projectId: string; path: string | null }
  | { type: 'OPEN_TAB'; tab: DocTab }
  /**
   * 只登记文档，**不改**当前窗格/焦点（G2-R2）。
   * 迟到的打开响应在"用户已经换了项目/窗格/文档"时只能走这条路径。
   *
   * B3 起它同时登记一个**未分组**视图实例（Host 已经为这次打开建了 View，
   * 没有记录就会变成无人认领的孤儿）；未分组实例不属于任何组。
   */
  | { type: 'OPEN_TAB_BACKGROUND'; tab: DocTab }
  /**
   * 打开一个**视图实例**（UI-F03-B3）：登记文档 + 建实例 + 放进组（可选激活）。
   *
   * `viewInstanceId` 与 `hostViewId` 都由调用方注入：前者是客户端身份，后者是 Host
   * 返回的真实 View。同一 (组, 文档) 已存在实例时只补 `hostViewId`、不重复创建。
   */
  | {
      type: 'OPEN_VIEW_INSTANCE';
      tab: DocTab;
      groupId: string;
      viewInstanceId: string;
      hostViewId: string | null;
      /** 缺省 = true（用户主动打开就该显示出来）。 */
      activate?: boolean;
    }
  /**
   * 后台登记一个视图实例（迟到响应 / 恢复）。
   *
   * 语义与 `OPEN_VIEW_INSTANCE` 的区别只有一条：**绝不改任何组的活动实例**。
   * 目标组仍会被记录（用户当初就是往那一组打开的），只是它不抢显示；
   * `groupId: null` 表示连组都不进（纯后台，Host 那个 View 由记录接管）。
   */
  | {
      type: 'OPEN_VIEW_INSTANCE_BACKGROUND';
      tab: DocTab;
      groupId: string | null;
      viewInstanceId: string;
      hostViewId: string | null;
    }
  /**
   * 只登记实例，**不动文档记录**（UI-F03-B3）。
   *
   * 用途：同一份文档要开第二格时，Host 会给一个新的 viewId，但缓冲/会话/版本都
   * 还是那一条——用 `OPEN_VIEW_INSTANCE` 会把整条文档记录覆盖成响应里的快照，
   * 那正是"第二个视图的旧响应覆盖第一个视图草稿"的入口。
   */
  | {
      type: 'REGISTER_VIEW_INSTANCE';
      docId: string;
      groupId: string | null;
      viewInstanceId: string;
      hostViewId: string | null;
      activate?: boolean;
    }
  /** 激活一个实例（它在自己的组里成为活动实例；焦点不变）。 */
  | { type: 'ACTIVATE_VIEW_INSTANCE'; viewInstanceId: string }
  | ({ type: 'MOVE_GROUP_TAB' } & GroupTabMove)
  /**
   * 关闭**一个**视图实例：只移除这一格。
   *
   * 其他实例保持不变，共享的文档记录也保持不变——除非这是该文档的最后一个实例，
   * 那时文档记录一并清理（没有视图的文档记录只会变成下次恢复的幽灵标签）。
   *
   * `expectedHostViewId`（R1）：**关闭响应回来时再核一次身份**。请求发出后那一格
   * 可能已经被替换（关闭 → 重开 → 同组同文档的新实例，`viewInstanceId` 还是同一个），
   * 带上它之后，"旧关闭响应删掉新实例"在 reducer 层就被拦住。
   */
  /**
   * 只摘掉一格。`keepRecord` 用于**关闭事务进行中的单格摘除**：
   * 那时不能顺手删文档记录——记录里还有用户的草稿，删掉就等于关掉了文档。
   */
  | {
      type: 'CLOSE_VIEW_INSTANCE';
      viewInstanceId: string;
      expectedHostViewId?: string | null;
      keepRecord?: boolean;
    }
  /**
   * 把这个实例的 Host View 标记为**已经释放**（实例回到 pending）。
   *
   * 用途是同一个：**Host View 已经确认释放，但 ViewInstance 必须保留**。目前有
   * 两条路径走到这里：
   *
   * 1. 模式切换中止（R3）：已经回收掉的视图必须从实例上摘下来（否则实例指向一个
   *    死 View，下一次编辑必失败），但**不能**删实例或删文档记录——草稿还在用户眼前；
   * 2. 整份关闭被新输入打断（B4-R1）：Host 那边确实已经没了，可用户正在看的那一格
   *    不能凭空消失（否则窗格变空、保存按钮禁用），于是留成 pending。
   *
   * 两条路径的后续完全一样：下一次编辑/保存会通过 `ensureHostView` 重新绑定一个
   * **新**的 Host View，挂回**原**实例。
   *
   * `expectedHostViewId` 是身份复核：期间那一格被换成新 View 时原样返回。
   */
  | {
      type: 'UNBIND_VIEW_INSTANCE';
      viewInstanceId: string;
      expectedHostViewId: string;
    }
  /**
   * 只删除文档记录（不碰 Host）。
   *
   * 关闭整份文档的最后一步用它：只有**确认文档名下已经没有任何实例**时才允许执行，
   * 否则原样返回。裸 `CLOSE_TAB` 会把还活着的 Host View 一起"忘记"掉。
   */
  | { type: 'REMOVE_DOC_RECORD'; docId: string }
  /** 记下一个没能释放的 Host View（待清理）。同一 viewId 重复记录只保留第一条。 */
  | { type: 'RECORD_ORPHAN_VIEW'; orphan: OrphanViewState }
  /** 待清理项已经有结论（重新释放成功 / 用户确认不再处理）。 */
  | { type: 'DISCARD_ORPHAN_VIEW'; hostViewId: string }
  | { type: 'TAB_PATCH'; docId: string; patch: Partial<Omit<DocTab, 'docId'>> }
  | { type: 'ACTIVATE_TAB'; docId: string }
  | { type: 'CLOSE_TAB'; docId: string }
  | {
      type: 'SAVE_RESULT';
      docId: string;
      status: SaveUiStatus;
      errorCode: string | null;
      dirty: boolean;
      documentState: string | null;
      baseVersion: string | null;
      revision: number | null;
      notice: string;
    }
  | { type: 'SET_PANE_MODE'; pane: PaneId; mode: ViewMode }
  | { type: 'FOCUS_PANE'; pane: PaneId }
  /**
   * 通用焦点接口（UI-F03-B2）：聚焦一个**真实存在**的视图组。
   *
   * 只有 `LayoutTree` 里有 Pane 的组能拿到焦点；休眠组（单视图时的 secondary）
   * 一律忽略——聚焦一个用户看不见的窗格，等于把下一次打开文档扔进黑洞。
   */
  | { type: 'FOCUS_GROUP'; groupId: string }
  | ResourcePaneCommitAction
  | {type:'RESOURCE_COMPARE_COMMIT';steps:readonly ResourcePaneCommitAction[]}
  | {type:'RESOURCE_LAYOUT_RESTORE';layoutTree:LayoutTree;resources:PaneResourceState;focusGroupId:string}
  | {type:'TOGGLE_PANE_MAXIMIZED';groupId:string}
  | {type:'RESOURCE_PANE_TEXT';groupId:string}
  /**
   * 在指定窗格上再分割（UI-F03-B4-R3 / A1）。
   *
   * 语义全部委托给冻结的 `splitPane()`：被分割的 Pane **保留** `nodeId` 与 `groupId`，
   * 只是从叶子变成一个 split 的孩子。三个新身份都**随 action 传入**——reducer 内
   * 不做 `Date.now` / `Math.random` 之类的非确定性生成，否则同一份状态两次重放
   * 会得到两棵不同的树，测试与热重载都无从复现。
   *
   * 非法操作（目标组不在树上、身份重复、超出深度/窗格上限）**整体拒绝**：
   * 宁可这次点击无效，也不能留下"建了组但没有窗格"的半更新。
   */
  | {
      type: 'SPLIT_GROUP';
      /** Resource placement must never clone the underlying document. */
      empty?: true;
      groupId: string;
      orientation: LayoutOrientation;
      position: SplitPosition;
      newPaneNodeId: string;
      newSplitNodeId: string;
      newGroupId: string;
      ratio?: number;
    }
  /**
   * 调整**某一个** split 的比例（A2 / F）。
   *
   * `splitNodeId` 明确到节点，于是内层与外层的比例互不影响；`ratio` 走的是界面
   * 拖动区间（0.25~0.75），不是模型的 0.1~0.9 结构区间。
   */
  | { type: 'RESIZE_SPLIT'; splitNodeId: string; ratio: number }
  /**
   * 收起一个窗格（A3）。
   *
   * 它**不是**"关闭文档"：只让这个 Pane 从布局树里消失、兄弟顶上它的位置；
   * 对应的 ViewGroup 变成**休眠组**，实例、活动实例、展示模式、草稿全部保留。
   * 最后一个窗格不能收起（模型返回 `last-pane`，状态原样不动）。
   */
  | { type: 'COLLAPSE_GROUP'; groupId: string }
  /**
   * 把休眠组放回布局（A4）。
   *
   * 组身份**复用**，不重新生成、不复制实例；也不重新打开它已经绑定过的 Host View。
   * 落点是在 `targetGroupId` 那个窗格上再分割一次，所以同样需要外部注入新节点身份。
   */
  | {
      type: 'SHOW_GROUP';
      groupId: string;
      targetGroupId: string;
      orientation: LayoutOrientation;
      position: SplitPosition;
      newPaneNodeId: string;
      newSplitNodeId: string;
      ratio?: number;
    }
  /** 只改一个组的展示模式（A / C）：与"哪个文档在前面"是两件事。 */
  | { type: 'SET_GROUP_MODE'; groupId: string; mode: ViewMode }
  /** Apply a named, structure-only layout preset without changing document/group membership. */
  | { type: 'APPLY_LAYOUT_PRESET'; layoutTree: LayoutTree }
  /** 旧版布局接口（A5）：仍能表达旧双窗格，但不再是新工作区的布局权威。 */
  | { type: 'SET_LAYOUT'; layout: LayoutMode }
  | { type: 'SET_SPLIT_RATIO'; ratio: number }
  | { type: 'EDIT_DOC'; docId: string; text: string }
  | { type: 'NOTICE'; message: string };
