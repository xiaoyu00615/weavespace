/** 
 * 核心数据类型（P0 草案，非最终 SDK）。
 * 与 docs/04 的伪 TypeScript 对齐；字段只增不改，冻结前保持 DRAFT。
 */
import type { ErrorCode } from './errors.ts';
import type {RelatedResourceViewPort} from './related-resource.ts';
import type { PageRegionPlacement } from './page-regions.ts';

export type CommandStatus = 'APPLIED' | 'REJECTED' | 'FAILED' | 'UNKNOWN';
export type SaveStatus = 'COMMITTED' | 'CONFLICT' | 'FAILED' | 'UNKNOWN';
export type DocumentState =
  | 'CLEAN'
  | 'EDITING_DIRTY'
  | 'SAVING'
  | 'CONFLICT'
  | 'FAILED'
  | 'OUTCOME_UNKNOWN';
export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
export type PluginStatus =
  | 'DISCOVERED'
  | 'VALIDATED'
  | 'REGISTERED'
  | 'ACTIVATING'
  | 'ACTIVE'
  | 'DEACTIVATING'
  | 'INACTIVE'
  | 'BLOCKED_DEPENDENCY'
  | 'DENIED_PERMISSION'
  | 'FAILED'
  | 'QUARANTINED';

export interface ResourceRef {
  resourceId: string;
  uri: string;
  providerId: string;
  contentVersion?: string;
}

export interface DocumentStateView {
  sessionId: string;
  resourceId: string;
  baseVersion: string | null;
  revision: number;
  dirty: boolean;
  state: DocumentState;
  views: number;
  /**
   * 会话失效标记（G1）。与六态状态机**正交**：不改变 `state`，只表示"所属项目根
   * 已不可用，磁盘访问被拒绝"。草稿与 revision/baseVersion 一律保持原值。
   */
  stale?: {
    reason: string;
    since: string;
  };
}

export interface CommandEnvelope<T = unknown> {
  commandId: string;
  idempotencyKey?: string;
  type: string;
  expectedVersion?: string;
  target?: ResourceRef;
  payload: T;
}

export interface CommandResult<T = unknown> {
  commandId: string;
  status: CommandStatus;
  result?: T;
  errorCode?: ErrorCode;
  resultingVersion?: string;
}

export interface EventEnvelope<T = unknown> {
  eventId: string;
  streamId: string;
  sequence: number;
  occurredAt: string;
  traceId: string;
  type: string;
  data: T;
}

export interface SaveResult {
  status: SaveStatus;
  errorCode?: ErrorCode;
  contentVersion?: string;
  durationMs?: number;
  /**
   * 本次提交写入的**对象身份**（LocalProvider 当前为 wsid1 精确身份）。
   *
   * LocalProvider 从排他创建的临时文件句柄取得身份，并在 rename 前复核归属。
   * 这是提交侧证据，不是当前路径身份、授权凭据或原子连续性保证；提交后目标仍可能被替换。
   * COMMITTED 的调用方还须独立核验当前路径；UNKNOWN 不得用于身份再绑定。
   * 缺失表示无法证明，绝不用目标路径的现有身份顶替。
   * 其他 Provider / 测试替身可以不提供此可选字段。
   */
  identity?: string;
}

export interface PluginManifest {
  id: string;
  version: string;
  apiVersion: string;
  fileExtensions: string[];
  provides: string[];
  requires: string[];
  requestedPermissions: string[];
  activationEvents: string[];
  /** 可选显示名，供插件管理页和工作台导航使用。 */
  displayName?: string;
  /** 面向用户的简短介绍；内置插件使用中文，最长 180 个字符。 */
  description?: string;
  entrypoints: { host?: string; client?: string };
}

/**
 * 查看器能力契约（能力标识 `file.viewer`，S10-A）。
 *
 * 插件只提供「如何把内容变成可显示节点」，**不**接触存储、会话或保存链路；
 * 宿主负责渲染与回退。返回值对 contracts 而言是不透明节点（`unknown`），
 * 由宿主按其渲染运行时解释，避免 contracts 反向依赖具体 UI 实现（ENG-002）。
 */
export interface ViewerRenderInput {
  content: string;
  path: string;
  /** Read-only binary input, never an editable document buffer. */
  bytes?: Uint8Array;
  /** Optional scoped, read-only associated raster resources. */
  relatedResources?: RelatedResourceViewPort;
  /** Opaque in-memory presentation scope, no data/read/write authority. */
  presentationScope?: object;
}

export interface ViewerCapability {
  /** 契约版本，与宿主 `CAPABILITY_API_MAJOR` 对齐。 */
  readonly apiVersion: string;
  /** 该实现可处理的扩展名（小写、含点）；由宿主据此选择实现。 */
  readonly extensions: readonly string[];
  readonly acceptsBytes?: true;
  /** Optional static byte preflight for bounded multi-pane rendering; not a read grant. */
  inspectBytes?(path: string, bytes: Uint8Array): {readonly width:number;readonly height:number}|null;
  readonly acceptsRelatedResources?: true;
  readonly acceptsPresentationScope?: true;
  render(input: ViewerRenderInput): unknown;
}

/** Non-sensitive data exposed by the built-in workspace.contextPanel surface. */
export interface ContextPanelInput {
  readonly visiblePaneCount: number;
}

export interface ContextPanelCapability {
  readonly id: string;
  readonly title: string;
  readonly apiVersion: 1;
  readonly order: number;
  render(input: ContextPanelInput): unknown;
}

/** Presentation-only contract for trusted built-in workspace.bottom-panel providers. */
export interface BottomPanelInput {
  readonly visiblePaneCount: number;
  /**
   * Optional non-sensitive opaque ID of the Shell's active project, used only
   * as a default-selection hint by a bottom panel. Never a path, name, token
   * or permission; providers must not treat it as authorization.
   */
  readonly activeProjectId?: string | null;
}

export interface BottomPanelCapability {
  readonly id: string;
  readonly title: string;
  readonly apiVersion: 1;
  readonly order: number;
  /** Optional explicit page-region targets; absent preserves the legacy Dock. */
  readonly placements?: readonly PageRegionPlacement[];
  render(input: BottomPanelInput): unknown;
}

/**
 * Generic workspace.side-panel v1 contribution for trusted built-in plugins.
 * The opaque node may represent a complete internal view. No filesystem, model,
 * credentials or privileged host context is conveyed by this contract.
 */
export interface SidePanelInput {
  readonly visiblePaneCount: number;
  /** Opens only this contribution's settings in the shared host modal. */
  readonly openSettings?: () => void;
}

export interface SidePanelCapability {
  readonly id: string;
  readonly title: string;
  readonly apiVersion: 1;
  readonly order: number;
  /** Optional explicit page-region targets; absent preserves the legacy Dock. */
  readonly placements?: readonly PageRegionPlacement[];
  render(input: SidePanelInput): unknown;
}

/**
 * Optional owner-bound settings for one existing Side Dock contribution.
 * The navigation identity/order/title come exclusively from the Side Dock.
 * The plugin owns the opaque view and all of its business state; the host
 * provides no additional project, filesystem, or credential authority.
 */
export interface SettingsPageCapability {
  readonly apiVersion: 1;
  readonly panelId: string;
  render(): unknown;
}

/** 结构化日志记录（docs/09 必填字段）。 */
export interface LogRecord {
  timestamp: string;
  level: LogLevel;
  module: string;
  event: string;
  runId: string;
  traceId: string;
  operationId?: string;
  resourceId?: string;
  actorId?: string;
  result?: string;
  errorCode?: ErrorCode;
  durationMs?: number;
  [extra: string]: unknown;
}

/** Serializable primary-page metadata; never grants host authority. */
export interface PrimaryPageDescriptor {
  readonly id: string;
  readonly title: string;
  readonly position: 'top' | 'bottom';
  readonly order: number;
  readonly apiVersion: 1;
  readonly iconPath?: string;
}

/** Trusted bundled plugin primary page. No additional host authority is granted. */
export interface PrimaryPageCapability extends PrimaryPageDescriptor {
  render(): unknown;
}

/** Local display metadata only: not an actor ID, credential or model prompt. */
export interface LocalProfile { readonly displayName: string; readonly bio: string }
export interface LocalProfileReader { read(): LocalProfile; effectiveDisplayName(): string }
export interface LocalProfileStore extends LocalProfileReader { save(value: LocalProfile): boolean }
