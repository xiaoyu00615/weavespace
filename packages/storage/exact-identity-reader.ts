/**
 * 无损文件对象身份的**读取适配层**（FS-IDENTITY-FIX-02A）。
 *
 * ## 这一层为什么必须单独存在
 *
 * `packages/storage/exact-identity.ts` 是纯函数模块：它**不读磁盘**，也拒绝
 * `number` 身份。于是从"真实文件系统"到"合法 `ExactEntryIdentity`"之间必须有一段
 * 明确、可测试、只有它知道 `{ bigint: true }` 的代码——就是这里。
 *
 * ```text
 * 真实文件系统 Stats
 *         ↓  readPathIdentity / readHandleIdentity / identityFromStats
 * BigInt 身份读取适配层（本文件）
 *         ↓
 * exact-identity.ts（assertUsableIdentity / encodeExactIdentity / matchRecord）
 *         ↓
 * 合法 ExactEntryIdentity
 * ```
 *
 * ## 四条不肯让步的规则
 *
 * 1. **只读 bigint Stats**。`lstat(path)` / `handle.stat()` 不带参数时 `dev`/`ino`
 *    是 number，超过 `2^53-1` 就已经被舍入——那一步无法在事后修复。所以本文件
 *    的每一次读取都显式带 `{ bigint: true }`，并且**不存在**"先读 number 再转换"
 *    的分支。
 * 2. **失败不等于不存在**。`not-found` / `permission` / `io` / `unusable` 四类分开：
 *    把"读不出来"折叠成"不存在"，下游就会去删一个其实还在的对象。
 * 3. **本层只读身份，不判定资格**。不 import `path-safety.ts`，不做
 *    `resolveInBoundary`、不看 `isUntrustedResolution`——路径解析与边界策略仍由
 *    调用方负责（`B03`：不为了统一身份读取而改变任何调用点的路径解析方式）。
 * 4. **不解释"路径现在指向谁"**。`readHandleIdentity` 证明的是"这个句柄绑定的是
 *    哪个对象"，不证明"这个名字仍指向该对象"。两者之间的窗口是 `rename` 层的事，
 *    本文件不提供也不暗示任何原子性。
 *
 * ## 关于 `legacyIdentityText`
 *
 * 它是本文件里**唯一**允许出现 `Number(...)` 的地方，且用途严格限定为
 * "把精确身份格式化成既有持久化介质里那种有损十进制文本"。本轮不切换持久化编码
 * （`.ws-internal` / `manifest.json` / 回收记录 / hidden / metadata），所以写盘
 * 前仍然需要与旧代码**逐字节相同**的字符串。它**绝不能**用于比较或授权判定；
 * FIX-02B 切换编码后应当整段删除。
 */
import type { BigIntStats } from 'node:fs';
import { lstat, type FileHandle } from 'node:fs/promises';
import {
  ExactIdentityError,
  assertUsableIdentity,
  type ExactEntryIdentity,
} from './exact-identity.ts';

/**
 * 身份读取失败的原因。**分开是为了让调用方做不同的事**：
 *
 * | 原因 | 含义 | 调用方应有的反应 |
 * |---|---|---|
 * | `not-found` | 父链与末段都确认不存在（只有 `ENOENT`/`ENOTDIR`） | 可以按"不存在"处理 |
 * | `permission` | `EPERM`/`EACCES` | 权限错误，不能当成不存在 |
 * | `io` | 其余 IO 异常（`EBUSY`/`EIO`/未知） | 结果不确定，fail-closed |
 * | `unusable` | 读到了，但值不可用（0 / 越界 / 非 bigint） | 不产生任何身份，也不退化成路径匹配 |
 * | `no-bigint-stats` | Stats 没给出 bigint（防御性分支） | 平台不支持 → 能力受限 |
 */
export type IdentityReadFailure = 'not-found' | 'permission' | 'io' | 'unusable' | 'no-bigint-stats';

export type IdentityReadResult =
  | {
      readonly ok: true;
      /** 已通过 `assertUsableIdentity`：非零、无符号、≤ 2^64-1。 */
      readonly identity: ExactEntryIdentity;
      /** 同一次读取的完整 bigint Stats。**不要**另起一次读取来补其它字段。 */
      readonly stats: BigIntStats;
    }
  | {
      readonly ok: false;
      readonly reason: IdentityReadFailure;
      /** 面向诊断：不要用它做控制流（控制流只看 `reason`）。 */
      readonly detail: string;
      /** 原始错误码（`ENOENT` 等），便于上层复用既有的错误映射。 */
      readonly code?: string;
    };

function errorCodeOf(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function fail(reason: IdentityReadFailure, detail: string, code?: string): IdentityReadResult {
  return { ok: false, reason, detail, ...(code === undefined ? {} : { code }) };
}

/**
 * 把一次 IO 异常归类。只有 `ENOENT`/`ENOTDIR` 才允许被解释成"不存在"。
 *
 * 导出是为了能在**不制造真实权限故障**的前提下验证分类本身：Windows 上无法
 * 用 `chmod` 造出 `EACCES`，若把这条规则只藏在 `readPathIdentity` 里，
 * "权限错误不能被当成不存在"就永远测不到（`E05`）。
 */
export function classifyIdentityReadFailure(err: unknown): IdentityReadResult {
  const code = errorCodeOf(err);
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return fail('not-found', '对象不存在（ENOENT/ENOTDIR）', code);
  }
  if (code === 'EPERM' || code === 'EACCES') {
    return fail('permission', '权限不足（EPERM/EACCES）', code);
  }
  return fail('io', `读取身份失败${code === undefined ? '' : `（${code}）`}`, code);
}

/**
 * 从**已取得的** bigint Stats 里取出身份。
 *
 * 独立成函数的原因：`readPathIdentity` 与 `readHandleIdentity` 只差"怎么拿到 Stats"，
 * 拿到的解析与拒绝必须完全一致——否则两条入口会在边界值上给出不同结论。
 *
 * 拒绝顺序由 `assertUsableIdentity` 决定（非 bigint → 负数 → 越界 → 零值），
 * 这里只负责把它翻译成 `unusable`，**不自己实现第二套范围判断**。
 */
export function identityFromStats(stats: BigIntStats): IdentityReadResult {
  const dev = (stats as { readonly dev?: unknown }).dev;
  const ino = (stats as { readonly ino?: unknown }).ino;
  if (typeof dev !== 'bigint' || typeof ino !== 'bigint') {
    // 调用方没带 `{ bigint: true }`（或平台不给）。绝不在事后把 number 转成 bigint：
    // 那一步的舍入已经发生过了，转回来的只是"看起来精确"的假值。
    return fail(
      'no-bigint-stats',
      'Stats 的 dev/ino 不是 bigint；读取时必须带 { bigint: true }',
    );
  }
  try {
    assertUsableIdentity({ dev, ino });
  } catch (err) {
    const code = err instanceof ExactIdentityError ? err.code : 'UNKNOWN';
    return fail('unusable', `身份不可用（${code}）`);
  }
  return { ok: true, identity: { dev, ino }, stats };
}

/**
 * 按路径读取身份（**不跟随**链接，语义与 `lstat` 一致）。
 *
 * 不改成 `stat`：调用点原本是 `lstat` 的地方要的正是"这一项本身是谁"
 * （链接自身而不是目标）。为统一读取而改成 `stat` 会悄悄改变安全语义（`B03`）。
 */
export async function readPathIdentity(absPath: string): Promise<IdentityReadResult> {
  let stats: BigIntStats;
  try {
    stats = await lstat(absPath, { bigint: true });
  } catch (err) {
    return classifyIdentityReadFailure(err);
  }
  return identityFromStats(stats);
}

/**
 * 按句柄读取身份。
 *
 * 只证明"**该句柄绑定的对象**是哪一个"。句柄不锁定路径：同一路径可能在
 * `open` 之后被替换，而本函数仍会返回原对象——这正是 `lstat` + `handle.stat`
 * 两次读取要比对的原因（见 `local-provider.ts` 的 `readPlainFileSafely`）。
 *
 * 不延长句柄生命周期：调用方仍按原逻辑关闭，本函数不做任何缓存。
 */
export async function readHandleIdentity(handle: FileHandle): Promise<IdentityReadResult> {
  let stats: BigIntStats;
  try {
    stats = await handle.stat({ bigint: true });
  } catch (err) {
    return classifyIdentityReadFailure(err);
  }
  return identityFromStats(stats);
}

/**
 * 两个**精确**身份是否是同一个对象标识。
 *
 * 为什么不用 `===` 直接比对象：身份来自不同读取点（句柄 / 路径 / 上一次核验），
 * 是两个独立对象。这里逐字段比 bigint——**没有任何 `Number(...)`**，
 * 因此两个不同的 64 位整数永远不会被判成相等。
 *
 * 注意它的语义上界：`true` 只表示"同一个对象标识"，**不表示对象连续**
 * （同一 ID 可能被真实复用），也不构成操作授权。
 */
export function sameExactIdentity(
  left: ExactEntryIdentity | null,
  right: ExactEntryIdentity | null,
): boolean {
  return left !== null && right !== null && left.dev === right.dev && left.ino === right.ino;
}

/**
 * 把精确身份格式化成**既有持久化介质**使用的那种十进制文本（`<dev>:<ino>`）。
 *
 * ⚠️ 这是有损的，而且必须是"与旧代码完全相同的那种有损"：
 * 旧实现用 `lstat()` 的 number Stats 拼字符串，本函数用 `Number(bigint)` 复现同一次
 * 舍入。两者对同一个 `ino` 得到**逐字节相同**的十进制串，因此本轮写出的
 * `.ws-internal` / 清单内容不会因为"内部改成精确身份"而变化（产品决策 D-2/D-3：
 * 不覆盖原始历史身份、不动配置版本）。
 *
 * 三条使用纪律：
 * 1. **只能用于写盘 / 填对外字段**，绝不能用于比较或归属判定；
 * 2. 新代码不得调用它生成本轮之外的任何身份证据；
 * 3. FIX-02B 切换编码时应整段删除，而不是"顺便"改成本文件的其它函数。
 *
 * 它故意没有放进 `exact-identity.ts`：那个模块的纪律是"零 `Number()`"，
 * 而这里是**兼容边界**上的例外，必须一眼能看出它属于哪一侧。
 */
export function legacyIdentityText(identity: ExactEntryIdentity): string {
  return `${legacyComponentText(identity.dev)}:${legacyComponentText(identity.ino)}`;
}

function legacyComponentText(value: bigint): string {
  // 与 `String(numberStats.ino)` 等价：同一个 64 位整数经 double 舍入后的十进制写法
  return String(Number(value));
}

/**
 * 显式把 bigint `size` 转成 number，**超界返回 `null`**。
 *
 * `B05`：同一份 Stats 还承载 `size` / `nlink` / 类型信息。为了让身份读取变成
 * 无损而把 `lstat` 换成 `{ bigint: true }` 之后，这些字段也变成 bigint；
 * 如果直接参与 `=== expectedSize`（number）比较，会永远不等——所以转换必须
 * 显式、且能被测试观察到。超界时返回 `null` 而不是悄悄截断：调用方据此
 * fail-closed，与 `isTrashSizeSupported` 的既有策略一致。
 */
export function sizeAsNumber(stats: BigIntStats): number | null {
  const value = Number(stats.size);
  return Number.isSafeInteger(value) ? value : null;
}

/** 同上，用于 `nlink`（真实文件系统的链接数远小于 2^53，超界只可能是异常）。 */
export function nlinkAsNumber(stats: BigIntStats): number | null {
  const value = Number(stats.nlink);
  return Number.isSafeInteger(value) ? value : null;
}
