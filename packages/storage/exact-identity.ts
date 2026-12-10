/**
 * 无损文件对象身份的**纯函数**模块（FS-IDENTITY-FIX-01）。
 *
 * ## 这个模块解决什么
 *
 * 生产侧现在的身份是 `String(stats.dev) + ':' + String(stats.ino)`（`local-provider.ts`
 * 的 `identityOfStats`）。`lstat()` 不带 `bigint: true` 时 `ino`/`dev` 是 **number**，
 * 超过 `2^53-1` 的值会先被 double 舍入，再被写成十进制——写进配置的那串数字
 * 就已经不是磁盘上那个对象的 ID 了。本模块把"身份"改成一个**无损的大整数对**，
 * 并提供规范化编码、严格解析与三值比较。
 *
 * ## 边界（本模块**不做**什么）
 *
 * - 不 import 任何东西：没有 `node:fs`，没有 Host / Shell / Provider。纯函数、
 *   零副作用、可离线测试。
 * - 不读取磁盘。`ExactEntryIdentity` 的取值由调用方从 `lstat(abs, { bigint: true })`
 *   一类**无损读取**里取得；本模块无法也不应判断那个值是怎么来的。
 * - 不做资格判定。不导出 `canDestroy()` / `authorize()` / `upgradeLegacyIdentity()`。
 *   `matchRecord()` 返回 `match` **只表示"这两份数据描述同一个对象标识"**，
 *   既不证明对象从未被替换（身份相同也可以是真的复用），也不构成任何操作授权。
 * - 不负责删除、修复或改写历史记录。历史字符串只能被**解析**成一个明确的分类，
 *   永远不会被"升级"成现场证据。
 *
 * ## 为什么比较必须用 bigint，且为什么不能用 `Number()`
 *
 * `Number(bigint)` 是**丢信息的单向门**：它可以把两个不同的 64 位整数映射到同一个
 * double。一旦比较里出现 `Number(...)`，"两个不同的对象 ID 判成相等"就只是输入
 * 碰巧越界的问题。本模块内**没有任何** `Number(...)` / `parseInt` / 浮点运算。
 *
 * 反例（都在 `tests/suites/139-fs-identity-exact.test.ts` 里当断言用）：
 * - `88946092642404940n`：`String(Number(x))` 与原值**逐字相同**，但
 *   `BigInt(Number(x))` = `88946092642404944n` —— 字符串看起来对，值其实错了；
 * - `1000000000000000128n`：`BigInt(Number(x))` 与原值相等（double 正好表示它），
 *   但 `String(Number(x))` = `"1000000000000000100"` —— 值对了，字符串却不是它。
 *
 * 也就是说"数值是否失真"和"字符串是否失真"是两个**互不蕴含**的指标。任何
 * "用字符串相等来证明值没变"的推理都是错的。
 *
 * ## R1 收紧的三处边界（FS-IDENTITY-FIX-01-R1）
 *
 * 1. **零值分量对历史值同样不作数**。`0:5` / `5:0` / `0:0` 落在安全整数区间内，
 *    但"没有失真"不等于"可用"——判 `invalid(zero-component)`，比较只能得到
 *    `unprovable`。正常非零 legacy-safe 的匹配行为未变。
 * 2. **匹配入口自证**。`matchRecord` 不再相信参数的 `kind`：它用 `raw` 重新解析，
 *    要求分类与字段逐一吻合且字段是 bigint。手写的、跨进程来的、JSON 反序列化来的
 *    记录一律只能得到 `unprovable`，既不会 `match`，也不会被说成"明确不匹配"。
 * 3. **有界解析**。十进制分量先看长度（≤ 20 位）再做 `BigInt()`，避免拿一个
 *    十万位的字符串去分配大整数。
 */

/** 一个文件对象的无损身份：卷标识 + 对象标识，都是无符号 64 位整数。 */
export interface ExactEntryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/** 精确编码的命名空间前缀。见 `docs/evidence/fs-identity-design-01/exact-identity-contract.md` §2.3。 */
export const EXACT_IDENTITY_PREFIX = 'wsid1';

/** 段分隔符：与历史 `dev:ino` 保持一致，日志解析脚本不用重写。 */
export const EXACT_IDENTITY_SEPARATOR = ':';

/** 单个分量的上限：无符号 64 位全 1。超出即不是本平台可能给出的 ID。 */
export const MAX_IDENTITY_COMPONENT = 18446744073709551615n;

/**
 * 历史值"可以当精确证据"的上限：`2^53-1`（= `Number.MAX_SAFE_INTEGER`）。
 *
 * 为什么卡在这里而不是 `2^53`：`2^53` 本身能被 double 精确表示，但它已经不是
 * **安全整数**（加 1 就跳格）。历史值是不是精确，取决于写它的那一侧当时用的是
 * number 还是 bigint——这一点从字符串上**看不出来**。所以只有落在安全整数区间内，
 * "number 与 bigint 的十进制写法必然一致"这个前提才成立，历史值才配当精确证据。
 */
export const MAX_LEGACY_SAFE_COMPONENT = 9007199254740991n;

/**
 * 一个十进制分量最多允许的位数：`2^64-1` 是 20 位，21 位必然越界。
 *
 * 这道闸门是**先于 `BigInt()`** 的：`BigInt('9'.repeat(100000))` 在语法上是合法的，
 * 会真的分配一个十万位的大整数再拿去比较。解析的输入来自历史配置与回收记录，
 * 属于"别人写的字符串"，所以长度必须先卡住——**先看长度，再做转换**。
 *
 * 注意它**不替代**值域校验：`2^64` = `18446744073709551616` 恰好也是 20 位，
 * 所以长度通过之后仍必须和 `MAX_IDENTITY_COMPONENT` 比一次。
 */
const MAX_DECIMAL_DIGITS = 20;

/* ================================================================== */
/* 错误                                                                */
/* ================================================================== */

export type IdentityErrorCode =
  /** 传入的不是对象（`null` / `undefined` / 原始值）。 */
  | 'NOT_AN_OBJECT'
  /** 分量不是 bigint —— 包括 number。**不做自动转换**。 */
  | 'NOT_BIGINT'
  /** 负数：身份是无符号量，出现负数说明上游有 bug。 */
  | 'NEGATIVE'
  /** 超出无符号 64 位。 */
  | 'OUT_OF_RANGE'
  /** 分量为 0：本阶段不具备可用资格（见下方说明）。 */
  | 'ZERO_COMPONENT';

/**
 * 身份不可用。
 *
 * 为什么要一个专门的类而不是 `throw new Error('...')`：调用方（未来的 Provider）
 * 需要按**原因**分流——"这个文件系统不给身份"和"上游把 number 传进来了"是两件
 * 完全不同的事，前者该降级，后者该修 bug。
 */
export class ExactIdentityError extends Error {
  readonly code: IdentityErrorCode;

  constructor(code: IdentityErrorCode, message: string) {
    super(message);
    this.name = 'ExactIdentityError';
    this.code = code;
  }
}

/* ================================================================== */
/* 校验                                                                */
/* ================================================================== */

/**
 * 单个分量的运行时校验。**不返回规范化结果，只负责拒绝**。
 *
 * 为什么零值也不可用：本阶段采取保守策略——`dev === 0` 通常是"取不到"的信号
 * （某些 API 在失败路径上返回 0 而不是抛错），而 `ino === 0` 在真实文件上几乎
 * 不出现。把一个"可能是取不到"的值当成强身份，比拒绝它危险得多。
 *
 * 这是一条**当前产品约束**，不是"所有文件系统的 dev=0 都必然无效"的断言：
 * 真出现 dev 恒为 0 的文件系统，正确做法是在那时显式放开并补测试，而不是现在
 * 靠猜。
 */
function checkComponent(label: 'dev' | 'ino', value: unknown): bigint {
  if (typeof value !== 'bigint') {
    throw new ExactIdentityError(
      'NOT_BIGINT',
      `${label} must be a bigint (got ${value === null ? 'null' : typeof value}); ` +
        'convert number stats with { bigint: true } at the read site instead',
    );
  }
  if (value < 0n) {
    throw new ExactIdentityError('NEGATIVE', `${label} must be unsigned (got ${value.toString()})`);
  }
  if (value > MAX_IDENTITY_COMPONENT) {
    throw new ExactIdentityError(
      'OUT_OF_RANGE',
      `${label} exceeds unsigned 64-bit (got ${value.toString()})`,
    );
  }
  if (value === 0n) {
    throw new ExactIdentityError('ZERO_COMPONENT', `${label} of 0 is not usable as an identity`);
  }
  return value;
}

/**
 * 断言这个身份"可用"，否则抛 `ExactIdentityError`。
 *
 * 类型标注说的是"调用方应该传什么"，**不是**"运行时一定是那样"：
 * `as` 断言、`JSON.parse` 的返回值、跨进程边界都能把 number 塞进来。
 * 所以这里做真正的运行时检查，编码函数也复用它。
 */
export function assertUsableIdentity(id: ExactEntryIdentity): void {
  if (typeof id !== 'object' || id === null) {
    throw new ExactIdentityError('NOT_AN_OBJECT', 'identity must be an object with dev and ino');
  }
  const view = id as unknown as { readonly dev?: unknown; readonly ino?: unknown };
  checkComponent('dev', view.dev);
  checkComponent('ino', view.ino);
}

/** 内部用：把"可用/不可用"收敛成布尔，不导出（避免出现第二个"资格"入口）。 */
function isUsableIdentity(id: ExactEntryIdentity): boolean {
  try {
    assertUsableIdentity(id);
    return true;
  } catch {
    return false;
  }
}

/* ================================================================== */
/* 编码                                                                */
/* ================================================================== */

/**
 * 编码成规范形式 `wsid1:<dev>:<ino>`。
 *
 * 只接受 bigint，且**先校验再格式化**：如果先拼字符串再校验，非法值就会留下
 * 一条看起来合法的半成品。十进制、无前导零、无符号、无空白——同一个值只有
 * **一种**写法，否则字符串比较会失效。
 */
export function encodeExactIdentity(id: ExactEntryIdentity): string {
  assertUsableIdentity(id);
  const view = id as unknown as { readonly dev: bigint; readonly ino: bigint };
  return (
    EXACT_IDENTITY_PREFIX +
    EXACT_IDENTITY_SEPARATOR +
    view.dev.toString(10) +
    EXACT_IDENTITY_SEPARATOR +
    view.ino.toString(10)
  );
}

/* ================================================================== */
/* 解析                                                                */
/* ================================================================== */

export type IdentityInvalidReason =
  /** 不是字符串（`null` / number / 对象 ...）。 */
  | 'not-a-string'
  /** 空串。 */
  | 'empty'
  /** 含任何空白字符（含首尾）。 */
  | 'whitespace'
  /** 带版本前缀但不是 `wsid1`，或整串以一个未知的字母标记开头。 */
  | 'unknown-version'
  /** 段数不对（`wsid1:1` / `wsid1:1:2:3` / `1`）。 */
  | 'segment-count'
  /** 有空段（`wsid1::2` / `1:`）。 */
  | 'empty-segment'
  /** 带正负号（`+1` / `-1`）。 */
  | 'signed'
  /** 含非十进制数字字符（`0x1f` / `1e3` / `1.0` / `abc`）。 */
  | 'non-decimal'
  /** 前导零（`007`）。 */
  | 'leading-zero'
  /** 超出无符号 64 位。 */
  | 'out-of-range'
  /** 分量为 0：精确编码不会被产出；历史值也不作数（见 `parseStoredIdentity`）。 */
  | 'zero-component';

/** 历史上哪一段越出了安全整数区间。 */
export type LegacyUnsafeReason = 'dev' | 'ino';

/**
 * 一个已持久化的身份字符串的**解析结果**。解析与信任是两件事：
 * `kind` 说的是"这串东西长什么样"，不是"它能不能用来做危险的事"。
 */
export type ParsedIdentity =
  /** 规范精确编码。语法上由 `encodeExactIdentity` 产生。 */
  | {
      readonly kind: 'exact';
      readonly dev: bigint;
      readonly ino: bigint;
      /** 原始字符串，逐字保留。 */
      readonly raw: string;
    }
  /** 历史无前缀值，且两段都在安全整数区间内 → 十进制写法可信。 */
  | {
      readonly kind: 'legacy-safe';
      readonly dev: bigint;
      readonly ino: bigint;
      readonly raw: string;
    }
  /**
   * 历史无前缀值，但至少一段越出安全整数区间。
   *
   * **不因为"恰好能被 double 精确表示"而降级为 safe**：这类值当年是由 number
   * 写出来的，谁也不知道它是不是已经被舍入过一次。`unsafeComponents` 只作诊断。
   */
  | {
      readonly kind: 'legacy-unsafe';
      readonly dev: bigint;
      readonly ino: bigint;
      readonly raw: string;
      readonly unsafeComponents: readonly LegacyUnsafeReason[];
    }
  /** 形状不合契约。`raw` 保留原值（可能是非字符串），便于诊断。 */
  | { readonly kind: 'invalid'; readonly raw: unknown; readonly reason: IdentityInvalidReason };

/** 只由十进制数字组成，且无前导零（`0` 单独允许）。 */
const DECIMAL_SEGMENT_RE = /^(?:0|[1-9][0-9]*)$/;
/** 版本标记的形状：字母开头、字母数字混合，后跟冒号。 */
const VERSION_TOKEN_RE = /^([A-Za-z][A-Za-z0-9]*):/;
/** 字符串是不是以字母开头（用来识别"未知版本标记"这类输入）。 */
const STARTS_WITH_LETTER_RE = /^[A-Za-z]/;
/** 任何空白。 */
const HAS_WHITESPACE_RE = /\s/;
/** 正负号开头。 */
const HAS_SIGN_RE = /^[+-]/;
/** 纯数字（含前导零）。 */
const DIGITS_RE = /^[0-9]+$/;

function invalid(raw: unknown, reason: IdentityInvalidReason): ParsedIdentity {
  return { kind: 'invalid', raw, reason };
}

/**
 * 解析一段十进制分量。返回 `bigint` 或一个失败原因。
 *
 * 检查顺序是**刻意**的：先符号、再空段、再字符集、再前导零、最后范围。
 * 顺序变了错误码就会变，而调用方是按错误码分流的——所以顺序本身是契约的一部分。
 */
function parseDecimalSegment(
  segment: string,
): { readonly ok: true; readonly value: bigint } | { readonly ok: false; readonly reason: IdentityInvalidReason } {
  if (segment === '') return { ok: false, reason: 'empty-segment' };
  if (HAS_SIGN_RE.test(segment)) return { ok: false, reason: 'signed' };
  if (!DIGITS_RE.test(segment)) return { ok: false, reason: 'non-decimal' };
  if (!DECIMAL_SEGMENT_RE.test(segment)) return { ok: false, reason: 'leading-zero' };
  // 长度闸门：必须在 BigInt 转换之前（理由见 MAX_DECIMAL_DIGITS 注释）
  if (segment.length > MAX_DECIMAL_DIGITS) return { ok: false, reason: 'out-of-range' };
  const value = BigInt(segment);
  if (value > MAX_IDENTITY_COMPONENT) return { ok: false, reason: 'out-of-range' };
  return { ok: true, value };
}

/**
 * 解析一个已持久化的身份字符串。
 *
 * 四种结果对应**四种信任等级**，但本函数只负责前一半：
 * - `exact`：规范精确编码，值本身无损（但"这个值是谁写的"仍需调用方自己负责）；
 * - `legacy-safe`：历史值的两段都在安全整数区间内**且都非零**，十进制写法可信；
 * - `legacy-unsafe`：历史值越界，**永远不会**被 `matchRecord` 判成 `match`；
 * - `invalid`：形状不合契约（含 `0:5` 这类零值分量）。
 *
 * 不会丢弃 `raw`：调用方要显示、要迁移、要人工判定时，原始串是唯一的凭据。
 */
export function parseStoredIdentity(raw: unknown): ParsedIdentity {
  if (typeof raw !== 'string') return invalid(raw, 'not-a-string');
  if (raw === '') return invalid(raw, 'empty');
  // 先查空白：`" wsid1:1:2"` 与 `"wsid1:1:2"` 绝不能当成同一身份的两条记录
  if (HAS_WHITESPACE_RE.test(raw)) return invalid(raw, 'whitespace');

  let body = raw;
  let hasPrefix = false;
  const versionMatch = VERSION_TOKEN_RE.exec(raw);
  if (versionMatch !== null) {
    if (versionMatch[1] !== EXACT_IDENTITY_PREFIX) return invalid(raw, 'unknown-version');
    body = raw.slice(versionMatch[0].length);
    hasPrefix = true;
  } else if (STARTS_WITH_LETTER_RE.test(raw)) {
    // `wsid1` 没有冒号、`wsid` 之类：都当作"版本标记不成形"，而不是"历史值"
    return invalid(raw, 'unknown-version');
  }

  const segments = body.split(EXACT_IDENTITY_SEPARATOR);
  if (segments.length !== 2) return invalid(raw, 'segment-count');

  const dev = parseDecimalSegment(segments[0]);
  if (!dev.ok) return invalid(raw, dev.reason);
  const ino = parseDecimalSegment(segments[1]);
  if (!ino.ok) return invalid(raw, ino.reason);

  // 零值分量一律不作数，**历史值与精确编码同一标准**。
  //
  // 对精确编码：编码器拒绝 0，所以带前缀的 0 不可能是本模块产出的规范形。
  // 对历史值：`0` 落在安全整数区间内，但"在安全范围内"只说明这个十进制写法
  // 没有失真，**不说明它是个可用的身份**。`dev=0` 通常是"读不到"的信号，
  // `ino=0` 在真实文件上几乎不出现。把它当 legacy-safe 放行，等于用一个
  // 可能是占位符的值去匹配真实对象——所以这里判 invalid，raw 原样保留。
  if (dev.value === 0n || ino.value === 0n) return invalid(raw, 'zero-component');

  if (hasPrefix) {
    return { kind: 'exact', dev: dev.value, ino: ino.value, raw };
  }

  const unsafeComponents: LegacyUnsafeReason[] = [];
  if (dev.value > MAX_LEGACY_SAFE_COMPONENT) unsafeComponents.push('dev');
  if (ino.value > MAX_LEGACY_SAFE_COMPONENT) unsafeComponents.push('ino');
  if (unsafeComponents.length > 0) {
    return { kind: 'legacy-unsafe', dev: dev.value, ino: ino.value, raw, unsafeComponents };
  }
  return { kind: 'legacy-safe', dev: dev.value, ino: ino.value, raw };
}

/* ================================================================== */
/* 三值比较                                                            */
/* ================================================================== */

export type RecordMatch =
  | {
      readonly kind: 'match';
      /** 相等是由"规范精确编码"还是"历史安全值"得来的。授权判断必须看这个字段。 */
      readonly source: 'exact' | 'legacy';
    }
  | { readonly kind: 'mismatch'; readonly reason: 'exact-differs' | 'legacy-differs' }
  | {
      readonly kind: 'unprovable';
      readonly reason: 'invalid-record' | 'legacy-unsafe' | 'current-identity-unusable';
    };

/**
 * 让一条记录的**分类自证**：`kind` 必须与 `raw` 自身解析出来的分类一致，
 * 携带的 `dev`/`ino` 必须是 bigint 且与 `raw` 解析出的值逐一相等。
 *
 * 为什么需要这一步：`matchRecord(record: ParsedIdentity, ...)` 的类型标注只是
 * 调用方一侧的承诺。真正的 record 来自 `JSON.parse` 过的配置、回收记录、跨进程
 * 消息——到了运行时它就是 `unknown`。只要有人手写一个
 * `{ kind: 'legacy-safe', dev: <任意大数>, ino: <任意>, raw: <随便> }`，
 * 不做自证就会直接进数值比较，把一个"越界的历史值"判成 match。
 *
 * 复用的是同一个 `parseStoredIdentity`，**不维护第二套分类逻辑**：分类的唯一
 * 权威是 raw 本身，`kind` 与字段都只是对它的一次**声称**。
 *
 * 返回 `null` 表示这条记录实际不可信。
 */
function verifyRecord(record: unknown): ParsedIdentity | null {
  if (typeof record !== 'object' || record === null) return null;
  const view = record as {
    readonly kind?: unknown;
    readonly dev?: unknown;
    readonly ino?: unknown;
    readonly raw?: unknown;
  };
  const claimed = view.kind;
  if (
    claimed !== 'exact' &&
    claimed !== 'legacy-safe' &&
    claimed !== 'legacy-unsafe' &&
    claimed !== 'invalid'
  ) {
    // 未知 kind 不能"落到最后一个分支"被当成 legacy-safe
    return null;
  }
  const reparsed = parseStoredIdentity(view.raw);
  // 分类必须与 raw 自证的结果一致；非法 raw 声称成可用分类同样不可信
  if (reparsed.kind !== claimed) return null;
  if (reparsed.kind === 'invalid') return reparsed;
  if (typeof view.dev !== 'bigint' || typeof view.ino !== 'bigint') return null;
  if (reparsed.dev !== view.dev || reparsed.ino !== view.ino) return null;
  return reparsed;
}

/**
 * 比较一条**已持久化**的记录与一个**当前**身份。
 *
 * 判定表（顺序即优先级，调用方按 `kind` 分流）：
 *
 * | 记录 | 当前 | 结果 |
 * |---|---|---|
 * | 记录不可自证（kind/raw 不一致、字段非 bigint、未知 kind） | 任意 | `unprovable('invalid-record')` |
 * | exact，数值相等 | 可用 | `match(source: 'exact')` |
 * | exact，数值不同 | 可用 | `mismatch('exact-differs')` |
 * | legacy-safe，数值相等 | 可用 | `match(source: 'legacy')` |
 * | legacy-safe，数值不同 | 可用 | `mismatch('legacy-differs')` |
 * | legacy-unsafe | 任意 | `unprovable('legacy-unsafe')` |
 * | invalid（含零值分量 `0:5`） | 任意 | `unprovable('invalid-record')` |
 * | 任意可自证记录 | 不可用 | `unprovable('current-identity-unusable')` |
 *
 * 四条不肯让步的规则：
 *
 * 1. **`unprovable` 不是 `mismatch`**。"看不见"和"不存在"是两件事：把前者折叠成
 *    后者，会让"其实还在、只是我认不出"的记录被当成垃圾清掉。
 * 2. `legacy-unsafe` 一律 `unprovable`，**不做舍入桶推断**。即便它的十进制写法
 *    与当前值逐字相同也不返回 `match`——那个写法本身可能就是舍入的产物。
 * 3. 记录必须先自证。**不可信的输入只能得到 `unprovable`，永远不会得到 `match`**，
 *    也不会得到"明确不匹配"这种更强的断言。
 * 4. `match` 只说明"同一个对象标识"，**不说明对象连续**（同一个 ID 可能被真实
 *    复用），更不构成操作授权。
 */
export function matchRecord(record: ParsedIdentity, current: ExactEntryIdentity): RecordMatch {
  const verified = verifyRecord(record);
  if (verified === null) return { kind: 'unprovable', reason: 'invalid-record' };
  if (verified.kind === 'invalid') return { kind: 'unprovable', reason: 'invalid-record' };
  // 先按记录侧分类：unsafe 与 invalid 都无法用于任何匹配，与当前值无关
  if (verified.kind === 'legacy-unsafe') return { kind: 'unprovable', reason: 'legacy-unsafe' };
  if (!isUsableIdentity(current)) {
    return { kind: 'unprovable', reason: 'current-identity-unusable' };
  }

  const view = current as unknown as { readonly dev: bigint; readonly ino: bigint };
  const equal = verified.dev === view.dev && verified.ino === view.ino;

  if (verified.kind === 'exact') {
    return equal ? { kind: 'match', source: 'exact' } : { kind: 'mismatch', reason: 'exact-differs' };
  }
  return equal ? { kind: 'match', source: 'legacy' } : { kind: 'mismatch', reason: 'legacy-differs' };
}
