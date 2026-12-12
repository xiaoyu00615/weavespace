/**
 * 真实改名 / 移动：请求形状校验 + Host 侧编排（UX-02C-02）。
 *
 * 职责单一：**不做 HTTP、不直接碰磁盘、不渲染菜单**。与 `create-entry.ts` 并列，
 * 但多了一层本阶段最高优先级的门禁——编辑会话保护。
 *
 * 安全顺序（不可交换）：
 *  1. 请求形状（零 IO）：浏览器只给 `projectId + 项目内相对路径 + 单段名称`；
 *  2. 项目级写授权（源与目标两条路径都授权）；
 *  3. `runtime.withStructureChange`：按项目置**准入独占**标记 → 排空在途 G-DISK 操作；
 *  4. 屏障内重新枚举 DocumentService 内部会话：源路径（目录则含全部后代）
 *     有活动 View / dirty / SAVING / OUTCOME_UNKNOWN / CONFLICT / FAILED 一律拒绝；
 *  5. `runtime.withDiskOp` → StorageProvider 的排他 `moveEntry`；
 *  6. 结果原样保留 `MOVED / REJECTED / UNKNOWN`，副作用已发生但无法确认时只读核对，
 *     **绝不自动重发、绝不自行回滚或删除**。
 *
 * 为什么第 3 步不可省：只做"检查无会话"再直接执行磁盘变更，检查与执行之间
 * 新来的 `/api/open` 会创建绑定到旧路径的 View。屏障让所有新准入在
 * `assertUsable` / `isAcceptingViews` 处被拒，已在途的由 `waitForZeroOps` 排空。
 * 它**不**复用、也不放宽项目撤销状态机（不进入 QUIESCING/REMOVING）。
 *
 * Shell 自述的"已关闭/无草稿"一概不采信：Host 只认 DocumentService 内部状态。
 * Shell 另有本地标签/草稿阻断（第二道门，防 Host 重启后的状态脱节）。
 */
import { ERROR_CODES, type ErrorCode } from '../../../packages/contracts/errors.ts';
import type { PermissionService } from '../../../packages/permission/index.ts';
import type { SessionGuardView } from '../../../packages/document/index.ts';
import type { StructureChangeCapability } from './project-runtime.ts';
import { metadataAnchorOf } from './metadata.ts';
import {
  entryRelativePath,
  parentDirOfEntry,
  validateEntryName,
  validateParentDir,
  type CreateEntryKind,
  type MoveEntryResult,
  type StorageProvider,
} from '../../../packages/storage/index.ts';

import {observeFileMutation,type FileMutationObserver} from './file-mutation-observer.ts';
import type { CopyEntryResult } from '../../../packages/storage/copy-entry.ts';

export type StructureKind = 'rename' | 'move' | 'copy';

/** 结构变更请求禁止携带的字段：任何一条都意味着客户端在自述路径或授权。 */
export const STRUCTURE_FORBIDDEN_FIELDS = [
  'path',
  'absolutePath',
  'absolute',
  'sourceAbsolutePath',
  'targetAbsolutePath',
  'rootDir',
  'root',
  'rootToken',
  'canonicalRoot',
  'providerId',
  'grantSource',
  'actorId',
  'content',
  'text',
  'expectedVersion',
  'sourceRoot',
  'targetRoot',
] as const;

export interface StructureChangeRequest {
  readonly projectId: string;
  readonly kind: StructureKind;
  readonly sourcePath: string;
  readonly targetParentDir: string;
  readonly targetName: string;
  /**
   * 源对象的**身份预期**（UX-02C-02-R2）：打开改名输入行 / 移动对话框时，
   * Shell 从那一行捕获的资源锚（32 位十六进制）。
   *
   * 它不是授权凭据，也不被直接采信：Host 会自己读一次源身份、按同一套规则
   * 重算锚再比对。它回答的问题只有一个——"用户当初指的是不是现在这个对象"。
   */
  readonly sourceAnchor: string;
  /**
   * **移动目标文件夹**的身份预期（UX-02C-02-R2.1）。
   *
   * 项目根用根层的 `projectAnchor`（根令牌摘要），普通文件夹用它所在层的锚。
   * 只有 `move` 需要：`rename` 的目标父目录由 Host 派生，不接受客户端指定，
   * 因此不存在"自由指定改名目录"的旁路。
   */
  readonly targetAnchor?: string;
}

/** 资源锚的形状：与 `metadataAnchorOf` 的输出一致（sha256 前 32 位小写十六进制）。 */
export const SOURCE_ANCHOR_RE = /^[0-9a-f]{32}$/;

export type ParseStructureResult =
  | { ok: true; request: StructureChangeRequest }
  | { ok: false; errorCode: ErrorCode; message: string };

export type StructureBlockerCode =
  | 'ACTIVE_VIEWS'
  | 'DIRTY'
  | 'SAVING'
  | 'OUTCOME_UNKNOWN'
  | 'CONFLICT';

const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * 解析结构变更请求。所有形状判定在**零 IO**的前提下完成。
 *
 * - `rename` 的目标父目录由 Host 从 `sourcePath` 派生，**不接受**客户端指定，
 *   因此改名端点不可能被当作移动端点用；
 * - `move` 必须显式给出目标父目录（空串 = 项目根）；
 * - 两者都只接受单段 `name`，不接受完整路径。
 */
export function parseStructureBody(
  body: Record<string, unknown>,
  kind: StructureKind,
): ParseStructureResult {
  for (const field of STRUCTURE_FORBIDDEN_FIELDS) {
    if (field in body) {
      return {
        ok: false,
        errorCode: 'ERR_COMMAND_INVALID',
        message: `不接受客户端提供的 ${field}`,
      };
    }
  }
  const rawProjectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  if (rawProjectId === '' || !PROJECT_ID_RE.test(rawProjectId)) {
    return { ok: false, errorCode: 'ERR_COMMAND_INVALID', message: '缺少或非法的 projectId' };
  }
  const source = validateParentDir(body.sourcePath);
  if (!source.ok || source.value === '') {
    return {
      ok: false,
      errorCode: 'ERR_ENTRY_SOURCE_INVALID',
      message: '缺少或非法的源相对路径',
    };
  }
  const name = validateEntryName(body.name);
  if (!name.ok) return { ok: false, errorCode: name.errorCode, message: name.message };

  let targetParentDir: string;
  if (kind === 'rename') {
    // 目标目录完全由服务端派生：浏览器无法借改名端点偷偷换目录
    if ('targetParentDir' in body && body.targetParentDir !== parentDirOfEntry(source.value)) {
      return {
        ok: false,
        errorCode: 'ERR_COMMAND_INVALID',
        message: '改名不允许改变所在目录',
      };
    }
    targetParentDir = parentDirOfEntry(source.value);
  } else {
    const dir = validateParentDir(body.targetParentDir);
    if (!dir.ok) return { ok: false, errorCode: dir.errorCode, message: dir.message };
    targetParentDir = dir.value;
  }

  /**
   * 源身份预期（UX-02C-02-R2）：**必填，零 IO**。
   *
   * 缺它不是"兼容老客户端"的场景，而是"这次操作说不清要改哪个对象"：
   * 因此明确报 `ERR_STRUCTURE_INTENT_MISSING`，绝不退化成按路径直接改。
   * 形状不对（长度/大小写/非十六进制）属于报文本身非法，报 `ERR_COMMAND_INVALID`。
   */
  const rawAnchor = typeof body.sourceAnchor === 'string' ? body.sourceAnchor.trim() : '';
  if (rawAnchor === '') {
    return {
      ok: false,
      errorCode: 'ERR_STRUCTURE_INTENT_MISSING',
      message: '缺少源文件的身份信息，未执行任何变更',
    };
  }
  if (!SOURCE_ANCHOR_RE.test(rawAnchor)) {
    return {
      ok: false,
      errorCode: 'ERR_COMMAND_INVALID',
      message: '源文件的身份信息形状非法',
    };
  }
  const anchor = rawAnchor;

  /**
   * 目标文件夹身份（R2.1）：同样**必填、零 IO**。
   *
   * 缺它不是"兼容老客户端"，而是"这次移动说不清要搬进哪个目录"：
   * 明确报 `ERR_STRUCTURE_INTENT_MISSING`（文案指向目标），绝不退化成按当前层表
   * 里的路径直接搬。
   */
  let targetAnchor: string | undefined;
  if (kind !== 'rename') {
    const rawTargetAnchor =
      typeof body.targetAnchor === 'string' ? body.targetAnchor.trim() : '';
    if (rawTargetAnchor === '') {
      return {
        ok: false,
        errorCode: 'ERR_STRUCTURE_INTENT_MISSING',
        message: '缺少目标文件夹的身份信息，未执行任何变更',
      };
    }
    if (!SOURCE_ANCHOR_RE.test(rawTargetAnchor)) {
      return {
        ok: false,
        errorCode: 'ERR_COMMAND_INVALID',
        message: '目标文件夹的身份信息形状非法',
      };
    }
    targetAnchor = rawTargetAnchor;
  }

  return {
    ok: true,
    request: {
      projectId: rawProjectId,
      kind,
      sourcePath: source.value,
      targetParentDir,
      targetName: name.value,
      sourceAnchor: anchor,
      ...(targetAnchor ? { targetAnchor } : {}),
    },
  };
}

/** 由 Host 内存会话快照算出阻断原因；空数组表示可以放行。 */
export function structureSessionBlockers(
  views: readonly SessionGuardView[],
): StructureBlockerCode[] {
  const out: StructureBlockerCode[] = [];
  const push = (code: StructureBlockerCode): void => {
    if (!out.includes(code)) out.push(code);
  };
  for (const view of views) {
    // 任何活动 View（哪怕内容干净）都绑定着旧路径，首版一律阻断
    if (view.activeViews > 0) push('ACTIVE_VIEWS');
    if (view.dirty) push('DIRTY');
    if (view.state === 'SAVING') push('SAVING');
    if (view.state === 'OUTCOME_UNKNOWN') push('OUTCOME_UNKNOWN');
    if (view.state === 'CONFLICT' || view.state === 'FAILED') push('CONFLICT');
  }
  return out;
}

export interface StructureChangeDeps {
  readonly mutationObserver?: FileMutationObserver;
  readonly request: StructureChangeRequest;
  readonly provider: StorageProvider;
  /** 授权维度：托管 Multi 为 `local:<projectId>`，由 Host 的项目句柄给出。 */
  readonly providerId: string;
  readonly permission: PermissionService;
  readonly actorId: string;
  /** 项目根令牌：锚派生要用它，与 `/api/tree` 与元数据端点是同一套规则。 */
  readonly rootToken: string;
  /** 只读枚举会话（DocumentService 内部状态，不采信 Shell）。 */
  sessionsUnder(projectId: string, pathPrefix: string): readonly SessionGuardView[];
  /**
   * 在**屏障内**读源对象的真实身份（`dev:ino`）。
   *
   * 必须走结构变更自己的磁盘通道：普通 `withDiskOp` 在屏障期间被拒，
   * 而这次读取正是"要动它之前先认清它"的一部分。
   */
  readSourceIdentity(capability: StructureChangeCapability, path: string): Promise<string | null>;
  /**
   * 在**屏障内**读**目标目录**的真实身份（UX-02C-02-R2.1）。
   *
   * 与源身份同一条通道：屏障期间普通 `withDiskOp` 已被拒，这次读取正是
   * "要往里放东西之前先认清这个目录"的一部分。
   */
  readTargetIdentity(capability: StructureChangeCapability, path: string): Promise<string | null>;
  /**
   * 结构变更专用磁盘通道：runtime.withStructureDiskOp（UX-02C-02-R1.1）。
   *
   * 必须带上 `withStructureChange` 交出的能力凭据；没有凭据（或凭据已过期）
   * 一律拒绝，因此它不能被用来绕过屏障。
   */
  withStructureDiskOp<T>(
    capability: StructureChangeCapability,
    fn: () => Promise<T>,
  ): Promise<T>;
  /** 结构变更准入独占 + 排空在途磁盘操作：runtime.withStructureChange。 */
  withStructureChange<T>(fn: (capability: StructureChangeCapability) => Promise<T>): Promise<T>;
}

export type ManagedStructureOutcome =
  | {
      status: 'APPLIED';
      sourcePath: string;
      targetPath: string;
      targetParentDir: string;
      targetName: string;
      kind: CreateEntryKind;
      contentSha256: string | null;
    }
  | { status: 'REJECTED'; errorCode: ErrorCode; blockedBy?: StructureBlockerCode[] }
  | { status: 'UNKNOWN'; errorCode: 'ERR_OUTCOME_UNKNOWN' };

function asKnownCode(raw: unknown): ErrorCode | undefined {
  return typeof raw === 'string' && raw in ERROR_CODES ? (raw as ErrorCode) : undefined;
}

function reject(errorCode: ErrorCode): ManagedStructureOutcome {
  return { status: 'REJECTED', errorCode };
}

/**
 * 执行一次结构变更。授权在屏障之外、会话检查在屏障之内、磁盘操作在 G-DISK 之内。
 * 屏障窗口内任何异常都不会留下"半开门"状态（finally 清除）。
 */
export async function runManagedStructureChange(
  deps: StructureChangeDeps,
): Promise<ManagedStructureOutcome> {
  const { request, provider, providerId, permission, actorId } = deps;
  if (request.kind === 'copy' ? typeof provider.copyEntry !== 'function' : typeof provider.moveEntry !== 'function') {
    return reject('ERR_COMMAND_UNSUPPORTED');
  }
  /**
   * 没有 `identityOf` 就无法回答"要改的是不是当初那个对象"。
   *
   * 这里**不提供**按路径直接改的旁路：那等于把 R2 要消灭的静默降级写回 Host。
   * 明确报"无法确认源身份"，让界面提示刷新/换 Provider，而不是冒险改错对象。
   */
  if (typeof provider.identityOf !== 'function') {
    return reject('ERR_ENTRY_IDENTITY_UNVERIFIED');
  }
  const targetPath = entryRelativePath(request.targetParentDir, request.targetName);

  // 项目级写授权：源与目标两条路径都要允许写，缺一不可
  for (const resourcePath of [request.sourcePath, targetPath]) {
    const decision = permission.authorize({ actorId, action: 'write', resourcePath, providerId });
    if (!decision.allowed) {
      return reject(asKnownCode(decision.errorCode) ?? 'ERR_PERMISSION_DENIED');
    }
  }

  if (request.kind === 'copy') {
    const read = permission.authorize({ actorId, action: 'read', resourcePath: request.sourcePath, providerId });
    if (!read.allowed) return reject(asKnownCode(read.errorCode) ?? 'ERR_PERMISSION_DENIED');
  }
  let copyInvoked = false;
  try {
    return await deps.withStructureChange(async (capability) => {
      // 屏障内重新问一次 Host 自己的会话表：目录按路径前缀覆盖全部后代文件
      const sessions = deps.sessionsUnder(request.projectId, request.sourcePath);
      const blockedBy = structureSessionBlockers(sessions);
      if (blockedBy.length > 0) {
        return {
          status: 'REJECTED' as const,
          errorCode: 'ERR_STRUCTURE_SESSION_BUSY' as const,
          blockedBy,
        };
      }

      /**
       * 读源身份 → 用**同一套规则**重算锚 → 与客户端预期比对。
       *
       * 顺序不能换：先有 Host 自己读到的 `dev:ino`，才有可比的锚。客户端给的
       * `sourceAnchor` 只作为前置条件参与比较，绝不反过来当身份来源。
       *
       * 三种失败各有明确领域结果：
       * - 读不出来（对象已消失）→ `ERR_RESOURCE_NOT_FOUND`；
       * - 读得到但与预期不符 → `ERR_ENTRY_SOURCE_CHANGED`（对象已被替换）；
       * - 连读都读不了（IO 失败）→ 按存储错误码拒绝。
       * 三种都发生在**任何磁盘副作用之前**。
       */
      let identity: string | null;
      try {
        identity = await deps.readSourceIdentity(capability, request.sourcePath);
      } catch (err) {
        return reject(asKnownCode((err as { errorCode?: unknown }).errorCode) ?? 'ERR_STORAGE_IO');
      }
      if (identity === null) {
        return reject('ERR_RESOURCE_NOT_FOUND');
      }
      const expectedAnchor = metadataAnchorOf({
        projectId: request.projectId,
        path: request.sourcePath,
        rootToken: deps.rootToken,
        identity,
      });
      if (expectedAnchor !== request.sourceAnchor) {
        return reject('ERR_ENTRY_SOURCE_CHANGED');
      }

      /**
       * 目标文件夹身份（UX-02C-02-R2.1 / D）：用户选中的目录必须还是那一个。
       *
       * 顺序排在源身份之后、任何磁盘副作用之前：
       * - 项目根没有 `dev:ino`，身份就是根令牌（磁盘连续性由 Provider 的
       *   `assertRootContinuity` 守护），因此这里只重算锚比对；
       * - 普通文件夹读一次真实身份，用**同一套规则**重算锚，与客户端预期比对。
       *
       * 失败分两种，都不动手：读不到（目录没了）→ `ERR_ENTRY_PARENT_INVALID`；
       * 读到了但不是那一个（删除重建）→ `ERR_ENTRY_TARGET_CHANGED`。
       * 源对象压根没被碰过，可以放心让用户重选。
       */
      let targetIdentity: string | null = null;
      if (request.kind !== 'rename') {
        if (request.targetParentDir === '') {
          const rootAnchor = metadataAnchorOf({
            projectId: request.projectId,
            path: '',
            rootToken: deps.rootToken,
            identity: deps.rootToken,
          });
          if (rootAnchor !== request.targetAnchor) return reject('ERR_ENTRY_TARGET_CHANGED');
        } else {
          let currentTarget: string | null;
          try {
            currentTarget = await deps.readTargetIdentity(capability, request.targetParentDir);
          } catch (err) {
            return reject(asKnownCode((err as { errorCode?: unknown }).errorCode) ?? 'ERR_STORAGE_IO');
          }
          // 目录已经不在了：沿用既有"目标父目录无效"语义（用户要做的是重选）
          if (currentTarget === null) return reject('ERR_ENTRY_PARENT_INVALID');
          const targetAnchor = metadataAnchorOf({
            projectId: request.projectId,
            path: request.targetParentDir,
            rootToken: deps.rootToken,
            identity: currentTarget,
          });
          if (targetAnchor !== request.targetAnchor) return reject('ERR_ENTRY_TARGET_CHANGED');
          targetIdentity = currentTarget;
        }
      }

      let result: MoveEntryResult | CopyEntryResult;
      try {
        if (request.kind === 'copy') {
          // A copy creates a new object at target; never emit a move/detach for the source.
          result = await deps.withStructureDiskOp(capability, () =>
            observeFileMutation(deps.mutationObserver,
              {projectId:request.projectId,kind:'save',path:targetPath},
              () => {
                copyInvoked = true;
                return provider.copyEntry!(request.sourcePath, request.targetParentDir, request.targetName, identity as string, targetIdentity);
              },
              copied => copied.status === 'COPIED'
                ? {status:'confirmed',targetPath:copied.targetPath}
                : {status:copied.status === 'REJECTED'?'rejected':'unknown'},
            ));
        } else result = await deps.withStructureDiskOp(capability, () =>
          observeFileMutation(deps.mutationObserver,
            {projectId:request.projectId,kind:'move',path:request.sourcePath,targetPath,sourceIdentity:identity as string},
            () => provider.moveEntry!(
              request.sourcePath,
              request.targetParentDir,
              request.targetName,
              identity as string,
              targetIdentity,
            ),
            moved => moved.status === 'MOVED'
              ? {status:'confirmed',targetPath:moved.targetPath}
              : {status:moved.status === 'REJECTED'?'rejected':'unknown'},
          ),
        );
      } catch (err) {
        if (copyInvoked) return { status: 'UNKNOWN', errorCode: 'ERR_OUTCOME_UNKNOWN' };
        return reject(asKnownCode((err as { errorCode?: unknown }).errorCode) ?? 'ERR_STORAGE_IO');
      }
      if (result.status === 'UNKNOWN') {
        return { status: 'UNKNOWN' as const, errorCode: 'ERR_OUTCOME_UNKNOWN' as const };
      }
      if (result.status === 'REJECTED') {
        return reject(asKnownCode(result.errorCode) ?? 'ERR_STORAGE_IO');
      }
      return {
        status: 'APPLIED' as const,
        sourcePath: result.sourcePath,
        targetPath: result.targetPath,
        targetParentDir: request.targetParentDir,
        targetName: request.targetName,
        kind: result.kind,
        contentSha256: result.contentSha256,
      };
    });
  } catch (err) {
    if (copyInvoked) return { status: 'UNKNOWN', errorCode: 'ERR_OUTCOME_UNKNOWN' };
    // 屏障准入失败（ERR_PROJECT_BUSY / QUIESCING / UNAVAILABLE / 排空超时）：
    // 此刻零磁盘副作用，按明确拒绝返回，绝不落到 UNKNOWN。
    return reject(asKnownCode((err as { errorCode?: unknown }).errorCode) ?? 'ERR_STORAGE_IO');
  }
}
