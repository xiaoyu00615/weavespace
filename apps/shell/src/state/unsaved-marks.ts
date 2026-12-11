/**
 * DR01 · 独立未保存标记通道 —— 纯存储基础（TASK-1A）
 *
 * 边界（必须保持）：
 * - 本模块是**独立命名空间**；不读写 V1 快照键、`LAST_KEY` 或任何运行时状态。
 * - 所有读取都通过注入的 `StorageLike`；无 React / DOM / Provider / Host 依赖。
 * - **零存储写入**：这里没有 setItem / removeItem 调用，也不旁置、不重建、不解除隔离。
 * - 时间与存储都是参数；`buildRecord` 是纯序列化，`digestOf` 是纯函数。
 *
 * 与 R7 设计文档的差异（TASK-1A 授权范围）：
 * - 读取函数显式接收 `storage`（设计文档省略是因为它假设模块被实例化）；
 * - `unsavedMarkKey` 对非法 workspaceKey 返回 null（禁止生成有效数据键）；
 * - `digestOf` 改用无歧义结构化 JSON + UTF-8 字节输入（R7 §4.2.1 的分隔符拼接有歧义）；
 * - FNV-1a 64 使用标准 BigInt 实现，输出仍是 16 位小写十六进制；
 * - `isQuarantined()` 为三态（null = 状态不可知），不把读取失败当作未隔离。
 */
import type { WorkspaceMode } from '../client/client-api.ts';
import {
  isSafeRelativePath,
  isWorkspaceKey,
  type StorageLike,
} from './workspace-persistence.ts';

// ---------------------------------------------------------------------------
// 键、版本与容量常量
// ---------------------------------------------------------------------------

export const MARKS_PREFIX = 'ws:workspace:v1:unsaved:';
export const MARKS_LAST_KEY = `${MARKS_PREFIX}last`;
export const MARKS_MOVING_KEY = `${MARKS_PREFIX}moving`;
export const MARKS_MOVING_CORRUPT_KEY = `${MARKS_PREFIX}moving:corrupt`;
/** 与 PERSIST_VERSION 独立；真实 PERSIST_VERSION 是 1，不是设计草稿里提到的 5。 */
export const MARKS_VERSION = 1 as const;

export const MAX_HINTS = 96;
export const MAX_MARKS = 120;
export const MAX_CARRY = 48;
export const MAX_MARK_ENTRIES = 512;
export const MAX_MOVING = 16;
export const MAX_DONE = 12;
export const MAX_CHAIN = 12;
export const MAX_ATTEMPTS = 5;
export const MAX_MARKS_LENGTH = 896 * 1024;
export const MAX_MOVING_LENGTH = 32 * 1024;
const MAX_ID_LENGTH = 256;
/** 事务 id 的明确长度约束：1–64 字符，首字符为字母或数字。 */
export const MAX_TXN_LENGTH = 64;
const TXN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** 非法身份不生成任何可用于读写的数据键。 */
export function unsavedMarkKey(workspaceKey: unknown): string | null {
  return isWorkspaceKey(workspaceKey) ? `${MARKS_PREFIX}${workspaceKey}` : null;
}

// ---------------------------------------------------------------------------
// 数据类型（只含文件身份；不含正文、运行时 id、凭据）
// ---------------------------------------------------------------------------

export interface UnsavedMark {
  projectId: string | null;
  path: string;
}

export interface MarksCommit {
  txn: string | null;
  digest: string;
}

export interface PersistedMarksV1 {
  version: typeof MARKS_VERSION;
  workspaceKey: string;
  savedAt: string;
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  degraded: boolean;
  commit: MarksCommit;
}

export interface PersistedPointerV1 {
  version: typeof MARKS_VERSION;
  workspaceKey: string;
  savedAt: string;
  digest: string;
  mode: WorkspaceMode;
  projects: string[];
}

export type MovingPhase = 'planned' | 'record-verified' | 'blocked' | 'done' | 'superseded';

export interface MovingEntry {
  txn: string;
  kind: 'move' | 'seed';
  from: string;
  to: string;
  ts: string;
  /** null = 计划尚未生成（seed 初始 / 预检失败 blocked）；永远不是交付证据。 */
  digest: string | null;
  attempts: number;
  phase: MovingPhase;
  degraded: boolean;
  /** Optional B4 source receipt; omitted only by legacy B1/B2/B3 entries. */
  sourceDigest?: string | null;
  sourceTxn?: string | null;
}

export interface PersistedMovingV1 {
  version: typeof MARKS_VERSION;
  savedAt: string;
  entries: MovingEntry[];
}

/** buildRecord / classifyCapacity 的输入；本轮不实现 planMarkSet。 */
export interface MarkPlanInput {
  marks: readonly UnsavedMark[];
  carry: readonly UnsavedMark[];
  presentationDegraded: boolean;
}

export interface BuildRecordOptions {
  /** 时间来源可注入；缺省为 new Date().toISOString()。 */
  now?: () => string;
}

// ---------------------------------------------------------------------------
// 四态结果
// ---------------------------------------------------------------------------

export type MarksReadKind = 'present' | 'absent' | 'invalid' | 'unavailable';
export type MarksInvalidReason =
  | 'parse' | 'version' | 'identity' | 'shape' | 'forbidden' | 'too-large';

export interface MarksRead {
  kind: MarksReadKind;
  /** 只有 present 时非空；其余一律空数组。 */
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  degraded: boolean;
  commit: MarksCommit | null;
  savedAt: string | null;
  reason?: MarksInvalidReason;
  writable: boolean;
  corrupt: boolean;
  /** getItem 原样返回值；absent / unavailable 为 null，不做 trim 或重新序列化。 */
  raw: string | null;
}

export type PointerInvalidReason = 'parse' | 'shape' | 'version';

export type PointerRead =
  | { kind: 'present'; workspaceKey: string; digest: string; mode: WorkspaceMode; projects: string[]; savedAt: string; raw: string }
  | { kind: 'absent' }
  | { kind: 'invalid'; reason: PointerInvalidReason; writable: boolean; raw: string }
  | { kind: 'unavailable' };

export type MovingInvalidReason = 'parse' | 'shape' | 'version' | 'too-large';

export type MovingRead =
  | { kind: 'present'; entries: MovingEntry[]; savedAt: string; raw: string }
  | { kind: 'absent' }
  | { kind: 'invalid'; reason: MovingInvalidReason; writable: boolean; raw: string }
  | { kind: 'unavailable' };

/** 隔离三态：未隔离 / 已隔离（原文）/ 状态不可知。 */
export type QuarantineRead =
  | { kind: 'unset' }
  | { kind: 'present'; raw: string }
  | { kind: 'unavailable' };

// ---------------------------------------------------------------------------
// 纯工具：身份、禁止字段、UTF-8、FNV-1a 64
// ---------------------------------------------------------------------------

const FORBIDDEN_KEYS = new Set([
  'buffer', 'content', 'text', 'body',
  'docId', 'sessionId', 'viewInstanceId', 'viewId', 'hostViewId',
  'baseVersion', 'revision',
]);

/**
 * 只检查属性名，不检查字符串内容（buffer.md 是合法文件名）。
 * 迭代遍历：异常深层 JSON 不会把读取 API 拖进栈溢出（R1-04）。
 */
export function hasForbiddenKey(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current !== null && typeof current === 'object') {
      for (const [key, child] of Object.entries(current)) {
        if (FORBIDDEN_KEYS.has(key)) return true;
        stack.push(child);
      }
    }
  }
  return false;
}

/** 持久化字段白名单：逐层精确检查属性名，不依赖 TypeScript 类型声明。 */
const RECORD_KEYS = ['version', 'workspaceKey', 'savedAt', 'marks', 'carry', 'degraded', 'commit'] as const;
const MARK_KEYS = ['projectId', 'path'] as const;
const COMMIT_KEYS = ['txn', 'digest'] as const;
const POINTER_KEYS = ['version', 'workspaceKey', 'savedAt', 'digest', 'mode', 'projects'] as const;
const MOVING_KEYS = ['version', 'savedAt', 'entries'] as const;
const MOVING_ENTRY_KEYS = ['txn', 'kind', 'from', 'to', 'ts', 'digest', 'attempts', 'phase', 'degraded', 'sourceDigest', 'sourceTxn'] as const;

export function keysAre(value: unknown, allowed: readonly string[]): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).every((key) => allowed.includes(key));
}

/** JSON.stringify 可能因异常深层结构抛栈溢出；返回 null 让调用方映射为 invalid。 */
function safeStringifyLength(value: unknown): number | null {
  try {
    return JSON.stringify(value).length;
  } catch {
    return null;
  }
}

/** 无分隔符歧义的身份表示：结构化 JSON 数组。 */
export function identityOf(mark: UnsavedMark): string {
  return JSON.stringify([mark.projectId === null ? null : mark.projectId, mark.path]);
}

function canonicalPair(mark: UnsavedMark): [string | null, string] {
  return [mark.projectId === null ? null : mark.projectId, mark.path];
}

function compareCanonical(a: [string | null, string], b: [string | null, string]): number {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * 明确哈希输入编码：WHATWG 风格 UTF-8（孤立 surrogate 替换为 U+FFFD）。
 * 不依赖 TextEncoder / Buffer，保持纯 TS。
 */
function utf8Bytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let cp = input.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const low = input.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >>> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >>> 12), 0x80 | ((cp >>> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >>> 18),
        0x80 | ((cp >>> 12) & 0x3f),
        0x80 | ((cp >>> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/**
 * 内容指纹：marks / carry 分别按结构化身份排序，连同 degraded 组成结构化 JSON，
 * 以 UTF-8 字节喂给标准 FNV-1a 64，输出 16 位小写十六进制。
 *
 * 非密码学哈希：只用于完整性判别，不提供抗碰撞的安全证明。
 */
export function digestOf(
  marks: readonly UnsavedMark[],
  carry: readonly UnsavedMark[],
  degraded: boolean,
): string {
  const payload = JSON.stringify({
    marks: marks.map(canonicalPair).sort(compareCanonical),
    carry: carry.map(canonicalPair).sort(compareCanonical),
    degraded,
  });
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  for (const byte of utf8Bytes(payload)) {
    hash = ((hash ^ BigInt(byte)) * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

// ---------------------------------------------------------------------------
// 校验小工具
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);
}

function isProjectId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_ID_LENGTH
    && !value.includes('/')
    && isSafeRelativePath(value);
}

function isMark(value: unknown): value is UnsavedMark {
  return isRecord(value)
    && (value.projectId === null || isProjectId(value.projectId))
    && isSafeRelativePath(value.path);
}

function isMode(value: unknown): value is WorkspaceMode {
  return value === 'legacy' || value === 'multi';
}

function isPhase(value: unknown): value is MovingPhase {
  return value === 'planned' || value === 'record-verified'
    || value === 'blocked' || value === 'done' || value === 'superseded';
}

// ---------------------------------------------------------------------------
// 纯序列化与容量分类
// ---------------------------------------------------------------------------

export function buildRecord(
  workspaceKey: string,
  plan: MarkPlanInput,
  txn: string | null,
  prev: MarksRead,
  options?: BuildRecordOptions,
): { record: PersistedMarksV1; encoded: string; digest: string } {
  // R1-02：显式构造每条标记，运行时丢弃任何未授权字段（类型声明不是运行时过滤）。
  const marks: UnsavedMark[] = plan.marks.map((entry) => ({
    projectId: entry.projectId === null ? null : entry.projectId,
    path: entry.path,
  }));
  const carry: UnsavedMark[] = plan.carry.map((entry) => ({
    projectId: entry.projectId === null ? null : entry.projectId,
    path: entry.path,
  }));
  const digest = digestOf(marks, carry, plan.presentationDegraded);
  const sameContent = prev.kind === 'present' && prev.commit?.digest === digest;
  const savedAt = sameContent && prev.savedAt
    ? prev.savedAt
    : (options?.now ?? (() => new Date().toISOString()))();
  const record: PersistedMarksV1 = {
    version: MARKS_VERSION,
    workspaceKey,
    savedAt,
    marks,
    carry,
    degraded: plan.presentationDegraded,
    commit: { txn, digest },
  };
  return { record, encoded: JSON.stringify(record), digest };
}

export type CapacityResult =
  | { ok: true; encoded: string; digest: string; record: PersistedMarksV1 }
  | { ok: false; reason: 'too-many' | 'carry-exceeded' | 'too-large' };

/** 只读分类：不裁剪、不写入；MAX_MARKS 是预算而非脏标签硬上限。 */
export function classifyCapacity(
  workspaceKey: string,
  plan: MarkPlanInput,
  txn: string | null,
  prev: MarksRead,
  options?: BuildRecordOptions,
): CapacityResult {
  if (plan.marks.length + plan.carry.length > MAX_MARK_ENTRIES) return { ok: false, reason: 'too-many' };
  if (plan.carry.length > MAX_CARRY) return { ok: false, reason: 'carry-exceeded' };
  const built = buildRecord(workspaceKey, plan, txn, prev, options);
  if (built.encoded.length > MAX_MARKS_LENGTH) return { ok: false, reason: 'too-large' };
  return { ok: true, encoded: built.encoded, digest: built.digest, record: built.record };
}

// ---------------------------------------------------------------------------
// 四态读取（只读；任何异常都不得降级为 absent）
// ---------------------------------------------------------------------------

function unavailableMarks(): MarksRead {
  return {
    kind: 'unavailable', marks: [], carry: [], degraded: false,
    commit: null, savedAt: null, writable: false, corrupt: false, raw: null,
  };
}

function invalidMarks(
  reason: MarksInvalidReason,
  raw: string,
  writable: boolean,
  corrupt: boolean,
): MarksRead {
  return {
    kind: 'invalid', marks: [], carry: [], degraded: false,
    commit: null, savedAt: null, reason, writable, corrupt, raw,
  };
}

export function readUnsavedMarks(storage: StorageLike | null, workspaceKey: string): MarksRead {
  const key = unsavedMarkKey(workspaceKey);
  if (key === null) {
    return {
      kind: 'invalid', marks: [], carry: [], degraded: false,
      commit: null, savedAt: null, reason: 'identity',
      writable: false, corrupt: false, raw: null,
    };
  }
  if (storage === null) return unavailableMarks();

  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return unavailableMarks();
  }
  if (raw === null) {
    return {
      kind: 'absent', marks: [], carry: [], degraded: false,
      commit: null, savedAt: null, writable: true, corrupt: false, raw: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalidMarks('parse', raw, true, true);
  }
  if (!isRecord(parsed)) return invalidMarks('shape', raw, true, true);
  if (parsed.version !== MARKS_VERSION) return invalidMarks('version', raw, false, false);
  if (parsed.workspaceKey !== workspaceKey || !isWorkspaceKey(parsed.workspaceKey)) {
    return invalidMarks('identity', raw, false, false);
  }
  if (!isIsoDate(parsed.savedAt)) return invalidMarks('shape', raw, true, true);
  if (!Array.isArray(parsed.marks) || !Array.isArray(parsed.carry)
      || parsed.marks.length > MAX_MARK_ENTRIES || parsed.carry.length > MAX_CARRY
      // R1-01：总条数独立校验；MAX_MARKS 仍是展示预算，不在这里限制脏标签。
      || parsed.marks.length + parsed.carry.length > MAX_MARK_ENTRIES) {
    return invalidMarks('shape', raw, true, true);
  }
  if (!isRecord(parsed.commit) || !isDigest(parsed.commit.digest)
      || !(parsed.commit.txn === null || typeof parsed.commit.txn === 'string')
      || typeof parsed.degraded !== 'boolean') {
    return invalidMarks('shape', raw, true, true);
  }
  // R1-02：逐层白名单先于递归检查，深层未知字段不会触发栈溢出。
  if (!keysAre(parsed, RECORD_KEYS) || !keysAre(parsed.commit, COMMIT_KEYS)
      || !parsed.marks.every((entry) => keysAre(entry, MARK_KEYS))
      || !parsed.carry.every((entry) => keysAre(entry, MARK_KEYS))
      || hasForbiddenKey(parsed)
      || !parsed.marks.every(isMark)
      || !parsed.carry.every(isMark)) {
    return invalidMarks('forbidden', raw, true, true);
  }
  if (digestOf(parsed.marks as UnsavedMark[], parsed.carry as UnsavedMark[], parsed.degraded)
      !== parsed.commit.digest) {
    return invalidMarks('shape', raw, true, true);
  }
  const serializedLength = safeStringifyLength(parsed);
  if (serializedLength === null || serializedLength > MAX_MARKS_LENGTH) {
    return invalidMarks(serializedLength === null ? 'shape' : 'too-large', raw, true, true);
  }

  return {
    kind: 'present',
    marks: parsed.marks as UnsavedMark[],
    carry: parsed.carry as UnsavedMark[],
    degraded: parsed.degraded,
    commit: { txn: parsed.commit.txn as string | null, digest: parsed.commit.digest },
    savedAt: parsed.savedAt,
    writable: true,
    corrupt: false,
    raw,
  };
}

function readJson(storage: StorageLike | null, key: string):
  | { kind: 'missing' }
  | { kind: 'unavailable' }
  | { kind: 'raw'; raw: string }
{
  if (storage === null) return { kind: 'unavailable' };
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return { kind: 'unavailable' };
  }
  return raw === null ? { kind: 'missing' } : { kind: 'raw', raw };
}

export function readPointer(storage: StorageLike | null): PointerRead {
  const read = readJson(storage, MARKS_LAST_KEY);
  if (read.kind === 'unavailable') return { kind: 'unavailable' };
  if (read.kind === 'missing') return { kind: 'absent' };
  const { raw } = read;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'invalid', reason: 'parse', writable: true, raw };
  }
  if (!isRecord(parsed)) return { kind: 'invalid', reason: 'shape', writable: true, raw };
  if (parsed.version !== MARKS_VERSION) return { kind: 'invalid', reason: 'version', writable: false, raw };
  if (!keysAre(parsed, POINTER_KEYS)
      || !isWorkspaceKey(parsed.workspaceKey) || !isDigest(parsed.digest)
      || !isMode(parsed.mode) || !isIsoDate(parsed.savedAt)
      || !Array.isArray(parsed.projects) || parsed.projects.length > 16
      // R1-02：projects 是文件身份，逐条按项目 id 规则校验（非空、长度、相对路径）。
      || !parsed.projects.every((p: unknown) => isProjectId(p))) {
    return { kind: 'invalid', reason: 'shape', writable: true, raw };
  }
  return {
    kind: 'present',
    workspaceKey: parsed.workspaceKey,
    digest: parsed.digest,
    mode: parsed.mode,
    projects: parsed.projects as string[],
    savedAt: parsed.savedAt,
    raw,
  };
}

export function readMoving(storage: StorageLike | null): MovingRead {
  const read = readJson(storage, MARKS_MOVING_KEY);
  if (read.kind === 'unavailable') return { kind: 'unavailable' };
  if (read.kind === 'missing') return { kind: 'absent' };
  const { raw } = read;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'invalid', reason: 'parse', writable: true, raw };
  }
  if (!isRecord(parsed)) return { kind: 'invalid', reason: 'shape', writable: true, raw };
  if (parsed.version !== MARKS_VERSION) return { kind: 'invalid', reason: 'version', writable: false, raw };
  if (!isIsoDate(parsed.savedAt) || !Array.isArray(parsed.entries)) {
    return { kind: 'invalid', reason: 'shape', writable: true, raw };
  }
  // R1-05：体积防御先于逐条结构校验；未来版本已在上面优先拒绝。
  const serializedLength = safeStringifyLength(parsed);
  if (serializedLength === null) return { kind: 'invalid', reason: 'shape', writable: true, raw };
  if (serializedLength > MAX_MOVING_LENGTH) {
    return { kind: 'invalid', reason: 'too-large', writable: true, raw };
  }
  if (!keysAre(parsed, MOVING_KEYS) || parsed.entries.length > MAX_MOVING) {
    return { kind: 'invalid', reason: 'shape', writable: true, raw };
  }
  const validDigest = (digest: unknown, phase: unknown): boolean =>
    digest === null
      ? phase === 'planned' || phase === 'blocked'   // R1-03：只有尚未交付的阶段允许 null
      : isDigest(digest);
  const validEntry = (value: unknown): value is MovingEntry => {
    if (!isRecord(value) || !keysAre(value, MOVING_ENTRY_KEYS)) return false;
    const baseValid = typeof value.txn === 'string' && value.txn.length <= MAX_TXN_LENGTH && TXN_RE.test(value.txn)
      && (value.kind === 'move' || value.kind === 'seed')
      && isWorkspaceKey(value.from) && isWorkspaceKey(value.to)
      && value.from !== value.to
      && isIsoDate(value.ts) && validDigest(value.digest, value.phase)
      && Number.isInteger(value.attempts) && (value.attempts as number) >= 0
      && isPhase(value.phase) && typeof value.degraded === 'boolean';
    if (!baseValid) return false;

    // Source receipts are an optional, backward-compatible B4 extension.
    // Legacy B1/B2/B3 entries remain readable, but B4 will not delete a
    // still-present source record unless both receipt fields are present.
    const hasSourceDigest = Object.prototype.hasOwnProperty.call(value, 'sourceDigest');
    const hasSourceTxn = Object.prototype.hasOwnProperty.call(value, 'sourceTxn');
    if (hasSourceDigest !== hasSourceTxn) return false;
    if (!hasSourceDigest) return true;
    const sourceDigest = value.sourceDigest;
    const sourceTxn = value.sourceTxn;
    const validSourceTxn = sourceTxn === null
      || (typeof sourceTxn === 'string' && sourceTxn.length <= MAX_TXN_LENGTH && TXN_RE.test(sourceTxn));
    if (!validSourceTxn) return false;
    if (sourceDigest === null) return sourceTxn === null;
    return isDigest(sourceDigest);
  };
  if (!parsed.entries.every(validEntry)) {
    return { kind: 'invalid', reason: 'shape', writable: true, raw };
  }
  const entries = parsed.entries as MovingEntry[];
  const txns = new Set<string>();
  const unfinished = new Set<string>();
  for (const entry of entries) {
    if (txns.has(entry.txn)) return { kind: 'invalid', reason: 'shape', writable: true, raw };
    txns.add(entry.txn);
    if (entry.phase === 'planned' || entry.phase === 'record-verified' || entry.phase === 'blocked') {
      const direction = `${entry.from}->${entry.to}`;
      if (unfinished.has(direction)) return { kind: 'invalid', reason: 'shape', writable: true, raw };
      unfinished.add(direction);
    }
  }
  return { kind: 'present', entries, savedAt: parsed.savedAt, raw };
}

/** 三态隔离识别：旁置键存在即隔离；读取失败为不可知，不得当作未隔离。 */
export function readQuarantine(storage: StorageLike | null): QuarantineRead {
  const read = readJson(storage, MARKS_MOVING_CORRUPT_KEY);
  if (read.kind === 'unavailable') return { kind: 'unavailable' };
  if (read.kind === 'missing') return { kind: 'unset' };
  return { kind: 'present', raw: read.raw };
}

/** 兼容设计文档的布尔读法：null = 状态不可知（不是未隔离）。 */
export function isQuarantined(storage: StorageLike | null): boolean | null {
  const state = readQuarantine(storage);
  return state.kind === 'unavailable' ? null : state.kind === 'present';
}

export interface MarksReader {
  readUnsavedMarks(workspaceKey: string): MarksRead;
  readPointer(): PointerRead;
  readMoving(): MovingRead;
  readQuarantine(): QuarantineRead;
  isQuarantined(): boolean | null;
}

/** 绑定同一个存储实例；每次调用都重新读存储，不缓存任何状态。 */
export function createMarksReader(storage: StorageLike | null): MarksReader {
  return {
    readUnsavedMarks: (workspaceKey: string) => readUnsavedMarks(storage, workspaceKey),
    readPointer: () => readPointer(storage),
    readMoving: () => readMoving(storage),
    readQuarantine: () => readQuarantine(storage),
    isQuarantined: () => isQuarantined(storage),
  };
}

// ===========================================================================
// TASK-1B：存储写入层（仍然零运行时接入）
// ===========================================================================

export interface MarkRetentionView {
  lost: number;
  complete: boolean;
  retained?: number;
  droppedByPolicy?: number;
}

export interface MarksCountsView {
  dirty?: number;
  historicalIn?: number;
  historicalOverflow?: number;
  carried?: number;
  notDisplayed?: number;
  notRetained?: number;
}

/** 写入载荷。retention / counts 由未来的计划层提供；本轮只在存在时执行拒写判定。 */
export interface MarksPayload {
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  /** 与 plan.presentationDegraded 一一对应；不参与容量与删除判定。 */
  degraded: boolean;
  retention?: MarkRetentionView;
  counts?: MarksCountsView;
}

export interface RecordWriteOptions {
  /** 唯一事务身份来源；null = 普通写入。 */
  txn?: string | null;
  /** 写后读回验证；本轮默认始终验证，该字段保留为契约兼容性。 */
  verify?: boolean;
  /** 迁移的空集合证据：true 时保留空记录。 */
  keepEmpty?: boolean;
  /** Isolated storage capability only; never supplied by production autosave. */
  quarantinePolicy?: 'monotone-record-only';
}

export type MarksWriteReason =
  | 'unavailable' | 'unreadable' | 'quota' | 'too-many' | 'too-large'
  | 'capacity' | 'verify-failed' | 'delete-unconfirmed'
  | 'guarded' | 'guarded-monotone' | 'transaction-conflict';

export interface RecordWriteIntent {
  encoded: string;
  digest: string;
  removal: boolean;
  needWrite: boolean;
  refused: MarksWriteReason | null;
  record: PersistedMarksV1;
  /** Transient recheck evidence, never persisted or a CAS token. */
  quarantineProof?: { recordRaw: string; sampleRaw: string; journalRaw: string };
}

export type RecordWriteResult =
  | { ok: true; digest: string; wroteRecord: boolean; removed: boolean; verified: boolean }
  | { ok: false; reason: MarksWriteReason; wroteRecord: boolean; removed: boolean; digest: string | null };

export interface PointerMeta {
  mode: WorkspaceMode;
  projects: readonly string[];
}

export type RepairState = 'ok' | 'repair' | 'unknown';

export interface AutosaveWriteResult {
  record: RecordWriteResult;
  pointer: 'confirmed' | 'repaired' | 'failed' | 'cleared' | 'untouched';
  /** 本轮对指针键执行的 setItem / removeItem 次数。 */
  pointerWrites: number;
}

/** 只读快照存储：用来把候选字节交给读取端校验，绝不写真实存储。 */
function snapshotStorage(values: Record<string, string>): StorageLike {
  return {
    getItem: (key: string) => values[key] ?? null,
    setItem: () => { throw new Error('snapshot storage is read-only'); },
    removeItem: () => { throw new Error('snapshot storage is read-only'); },
  };
}

const isDigestString = (value: unknown): value is string => isDigest(value);
const isTxn = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= MAX_TXN_LENGTH && TXN_RE.test(value));

function nowIso(): string {
  return new Date().toISOString();
}

/** 一次读取得到的守卫快照：同一轮只读取一次日志，避免"首读成功、次读失败"被当成无冲突。 */
interface GuardSnapshot {
  quarantine: QuarantineRead;
  moving: MovingRead;
}

function readGuardSnapshot(storage: StorageLike | null): GuardSnapshot {
  return { quarantine: readQuarantine(storage), moving: readMoving(storage) };
}

/** 隔离 / 日志健康门禁：未知或损坏时，普通记录、指针与删除一律零写入。 */
function snapshotHealthy(guard: GuardSnapshot): boolean {
  if (guard.quarantine.kind !== 'unset') return false;
  return guard.moving.kind === 'present' || guard.moving.kind === 'absent';
}

function storageHealthy(storage: StorageLike | null): boolean {
  return snapshotHealthy(readGuardSnapshot(storage));
}

/**
 * 事务保护：只消费已验证的日志快照；invalid / unavailable 一律视为**可能冲突**并由
 * snapshotHealthy 拒绝，绝不解释成"没有事务"。
 */
function snapshotConflict(guard: GuardSnapshot, workspaceKey: string, txn: string | null): boolean {
  const moving = guard.moving;
  if (moving.kind !== 'present') return false;
  return moving.entries.some((item) => {
    if (item.phase === 'done' || item.phase === 'superseded') return false;
    if (item.from === workspaceKey) return true;
    return item.to === workspaceKey && item.txn !== txn;
  });
}

/**
 * 纯规划：读真实存储但不写。候选字节必须经过与 readUnsavedMarks 相同的校验路径
 * （把候选放进只读快照再读一次），不另写一套结构判据。
 */
export function planRecordWrite(
  storage: StorageLike | null,
  workspaceKey: string,
  payload: MarksPayload,
  options: Pick<RecordWriteOptions, 'txn' | 'keepEmpty' | 'quarantinePolicy'> = {},
): RecordWriteIntent {
  const txn = options.txn ?? null;
  const key = unsavedMarkKey(workspaceKey);
  const fail = (reason: MarksWriteReason, record: PersistedMarksV1 | null = null): RecordWriteIntent => ({
    encoded: '', digest: '', removal: false, needWrite: false, refused: reason,
    record: record ?? {
      version: MARKS_VERSION, workspaceKey, savedAt: '', marks: [], carry: [],
      degraded: false, commit: { txn: null, digest: '' },
    },
  });

  if (key === null || !isTxn(txn)) return fail('unreadable');
  if (!Array.isArray(payload.marks) || !Array.isArray(payload.carry)
      || typeof payload.degraded !== 'boolean'
      || !payload.marks.every((item) => keysAre(item, MARK_KEYS) && isMark(item))
      || !payload.carry.every((item) => keysAre(item, MARK_KEYS) && isMark(item))) {
    return fail('unreadable');
  }
  if (payload.retention && (payload.retention.lost > 0 || payload.retention.complete === false)) {
    return fail('capacity');
  }
  if ((payload.counts?.notRetained ?? 0) > 0) return fail('capacity');

  const prev = readUnsavedMarks(storage, workspaceKey);
  if (prev.kind === 'unavailable') return fail('unavailable');
  if (prev.kind === 'invalid' && !prev.writable) return fail('unreadable');
  const guard = readGuardSnapshot(storage);
  let quarantineProof: RecordWriteIntent['quarantineProof'];
  if (options.quarantinePolicy !== undefined) {
    // A caller flag is not evidence. Only an existing, validated ordinary
    // record and a repairable preserved sample plus an empty rebuilt journal
    // qualify. Do not repair, claim, migrate, delete, or touch the pointer.
    if (options.quarantinePolicy !== 'monotone-record-only'
        || guard.quarantine.kind !== 'present'
        || guard.moving.kind !== 'present' || guard.moving.entries.length !== 0
        || prev.kind !== 'present' || prev.raw === null || prev.commit?.txn !== null) {
      return fail('guarded');
    }
    const sample = readMoving(snapshotStorage({ [MARKS_MOVING_KEY]: guard.quarantine.raw }));
    if (sample.kind !== 'invalid' || !REPAIRABLE_REASONS.includes(sample.reason)) {
      return fail('guarded');
    }
    const nextIds = new Set([...payload.marks, ...payload.carry].map(identityOf));
    if (txn !== null || options.keepEmpty === true || nextIds.size === 0
        || payload.degraded !== prev.degraded
        || ![...prev.marks, ...prev.carry].every(mark => nextIds.has(identityOf(mark)))) {
      return fail('guarded-monotone');
    }
    quarantineProof = { recordRaw: prev.raw, sampleRaw: guard.quarantine.raw, journalRaw: guard.moving.raw };
  } else {
    if (!snapshotHealthy(guard)) return fail('guarded');
    if (snapshotConflict(guard, workspaceKey, txn)) return fail('transaction-conflict');
  }

  const built = buildRecord(workspaceKey, {
    marks: payload.marks, carry: payload.carry, presentationDegraded: payload.degraded,
  }, txn, prev);
  if (built.record.marks.length + built.record.carry.length > MAX_MARK_ENTRIES
      || built.record.carry.length > MAX_CARRY) return fail('too-many', built.record);
  if (built.encoded.length > MAX_MARKS_LENGTH) return fail('too-large', built.record);

  // 与读取端共用判据：候选字节必须能被正常读取为 present。
  const candidate = readUnsavedMarks(snapshotStorage({ [key]: built.encoded }), workspaceKey);
  if (candidate.kind !== 'present'
      || candidate.commit?.digest !== built.digest
      || candidate.commit?.txn !== txn) return fail('unreadable', built.record);

  const removal = built.record.marks.length === 0
    && built.record.carry.length === 0 && options.keepEmpty !== true;
  const needWrite = removal
    ? prev.kind !== 'absent'   // 可写 invalid 也必须真实删除；不可写 invalid 已在上面拒绝
    : !(prev.kind === 'present' && prev.raw === built.encoded && prev.commit?.txn === txn);
  return {
    encoded: built.encoded, digest: built.digest, removal, needWrite,
    refused: null, record: built.record,
    ...(quarantineProof ? { quarantineProof } : {}),
  };
}

/** A：只写记录。指针与日志键的写操作都交给其它接口。 */
export function writeMarksRecord(
  storage: StorageLike | null,
  workspaceKey: string,
  payload: MarksPayload,
  options: RecordWriteOptions = {},
): RecordWriteResult {
  const txn = options.txn ?? null;
  const intent = planRecordWrite(storage, workspaceKey, payload, {
    txn, keepEmpty: options.keepEmpty, quarantinePolicy: options.quarantinePolicy,
  });
  const failure = (reason: MarksWriteReason, wroteRecord: boolean, removed: boolean, digest: string | null): RecordWriteResult =>
    ({ ok: false, reason, wroteRecord, removed, digest });
  if (intent.refused !== null) return failure(intent.refused, false, false, null);
  const key = unsavedMarkKey(workspaceKey);
  if (key === null) return failure('unreadable', false, false, null);

  // Recheck the three exact raw values immediately before the single record write.
  // localStorage offers no multi-key CAS: this detects observable interleaving but
  // does not claim atomicity against another window racing after the final read.
  const proof = intent.quarantineProof;
  const matchesProof = (recordRaw: string): boolean => {
    if (!proof || !storage) return false;
    try {
      return storage.getItem(MARKS_MOVING_CORRUPT_KEY) === proof.sampleRaw
        && storage.getItem(MARKS_MOVING_KEY) === proof.journalRaw
        && storage.getItem(key) === recordRaw;
    } catch { return false; }
  };
  if (proof && (intent.removal || !matchesProof(proof.recordRaw))) {
    return failure('guarded', false, false, null);
  }

  if (intent.removal) {
    if (intent.needWrite) {
      try {
        storage?.removeItem(key);
      } catch {
        return failure('unavailable', false, false, intent.digest);
      }
      const after = readUnsavedMarks(storage, workspaceKey);
      if (after.kind !== 'absent') {
        return failure('delete-unconfirmed', true, false, intent.digest);
      }
      return { ok: true, digest: intent.digest, wroteRecord: true, removed: true, verified: true };
    }
    return { ok: true, digest: intent.digest, wroteRecord: false, removed: true, verified: true };
  }

  let wroteRecord = false;
  if (intent.needWrite) {
    try {
      storage?.setItem(key, intent.encoded);
    } catch (err) {
      /*
       * TASK-3B §8：配额不足与"存储不可用"必须分开上报。
       * `setItem` 抛 QuotaExceededError 时旧记录**没有被改写**（浏览器对单键 setItem 是
       * 原子的），所以这里仍然是 `wroteRecord: false`；只是原因不能笼统记成 unavailable，
       * 否则调用方无法区分"再等等/清理空间就行"与"存储根本用不了"。
       */
      const name = (err as { name?: string } | null)?.name;
      return failure(name === 'QuotaExceededError' ? 'quota' : 'unavailable', false, false, intent.digest);
    }
    wroteRecord = true;
  }
  const after = readUnsavedMarks(storage, workspaceKey);
  if (after.kind !== 'present'
      || after.commit?.digest !== intent.digest
      || after.commit?.txn !== txn
      || (proof !== undefined && (after.raw !== intent.encoded || !matchesProof(intent.encoded)))) {
    return failure('verify-failed', wroteRecord, false, intent.digest);
  }
  return { ok: true, digest: intent.digest, wroteRecord, removed: false, verified: true };
}

/** B：只写指针；目标记录必须存在且 digest 相符，写后读回 key + digest。 */
export function writePointer(
  storage: StorageLike | null,
  workspaceKey: string,
  digest: string,
  meta?: PointerMeta,
): boolean {
  const key = unsavedMarkKey(workspaceKey);
  if (key === null || !isDigestString(digest) || !storageHealthy(storage)) return false;
  const target = readUnsavedMarks(storage, workspaceKey);
  if (target.kind !== 'present' || target.commit?.digest !== digest) return false;
  const current = readPointer(storage);
  if (current.kind === 'unavailable'
      || (current.kind === 'invalid' && !current.writable)) return false;
  const mode = meta?.mode ?? 'legacy';
  const projects = meta?.projects ?? [];
  if (!isMode(mode) || projects.length > 16 || !projects.every(isProjectId)) return false;

  const raw = JSON.stringify({
    version: MARKS_VERSION, workspaceKey, savedAt: nowIso(), digest, mode,
    projects: [...projects],
  });
  try {
    storage?.setItem(MARKS_LAST_KEY, raw);
  } catch {
    return false;
  }
  const after = readPointer(storage);
  return after.kind === 'present' && after.workspaceKey === workspaceKey && after.digest === digest;
}

/** 只在记录已确认不存在、且指针确实指向本 key 时清理。 */
export function clearPointerIfOurs(storage: StorageLike | null, workspaceKey: string): boolean {
  const key = unsavedMarkKey(workspaceKey);
  if (key === null || !storageHealthy(storage)) return false;
  const record = readUnsavedMarks(storage, workspaceKey);
  if (record.kind !== 'absent') return false;
  const pointer = readPointer(storage);
  if (pointer.kind === 'absent') return true;
  if (pointer.kind !== 'present' || pointer.workspaceKey !== workspaceKey) return false;
  try {
    storage?.removeItem(MARKS_LAST_KEY);
  } catch {
    return false;
  }
  return readPointer(storage).kind === 'absent';
}

/** 无副作用三态判定：ok / repair / unknown（unavailable 不得当作缺失）。 */
export function pointerNeedsRepair(storage: StorageLike | null, workspaceKey: string): RepairState {
  const key = unsavedMarkKey(workspaceKey);
  if (key === null) return 'unknown';
  const record = readUnsavedMarks(storage, workspaceKey);
  if (record.kind === 'unavailable') return 'unknown';
  const pointer = readPointer(storage);
  if (pointer.kind === 'unavailable') return 'unknown';
  if (pointer.kind === 'invalid' && !pointer.writable) return 'unknown';
  if (record.kind === 'absent') {
    return pointer.kind === 'present' && pointer.workspaceKey === workspaceKey ? 'repair' : 'ok';
  }
  if (record.kind === 'invalid' && !record.writable) return 'unknown';
  if (pointer.kind !== 'present' || pointer.workspaceKey !== workspaceKey) return 'repair';
  return pointer.digest === record.commit?.digest ? 'ok' : 'repair';
}

/** 统计指针键写次数的只读装饰器。 */
function countedPointerStorage(storage: StorageLike | null): { storage: StorageLike | null; writes: () => number } {
  if (storage === null) return { storage, writes: () => 0 };
  let count = 0;
  return {
    writes: () => count,
    storage: {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        if (key === MARKS_LAST_KEY) count += 1;
        storage.setItem(key, value);
      },
      removeItem: (key) => {
        if (key === MARKS_LAST_KEY) count += 1;
        storage.removeItem(key);
      },
    },
  };
}

/**
 * C：独立组合接口（**不接入 autosave 调用链**）。
 * 本轮收敛：先判、再写记录、最后按记录真实状态修指针；不做记录写入前的指针预修复。
 */
export function writeMarksForAutosave(
  storage: StorageLike | null,
  workspaceKey: string,
  payload: MarksPayload,
  meta?: PointerMeta,
  options: RecordWriteOptions = {},
): AutosaveWriteResult {
  // Quarantine opt-in is record-only and must never enter autosave's pointer path.
  if (options.quarantinePolicy !== undefined) {
    return {
      record: { ok: false, reason: 'guarded', wroteRecord: false, removed: false, digest: null },
      pointer: 'untouched', pointerWrites: 0,
    };
  }
  const counted = countedPointerStorage(storage);
  const target = counted.storage;
  const pointerBefore = readPointer(target);
  if (pointerBefore.kind === 'unavailable') {
    return {
      record: { ok: false, reason: 'unavailable', wroteRecord: false, removed: false, digest: null },
      pointer: 'untouched', pointerWrites: 0,
    };
  }

  const intent = planRecordWrite(target, workspaceKey, payload, options);
  if (intent.refused !== null) {
    return {
      record: { ok: false, reason: intent.refused, wroteRecord: false, removed: false, digest: null },
      pointer: 'untouched', pointerWrites: 0,
    };
  }

  const record = writeMarksRecord(target, workspaceKey, payload, options);
  if (!record.ok) return { record, pointer: 'untouched', pointerWrites: counted.writes() };

  if (intent.removal) {
    // 只处理"确实指向本 key"的指针；清理失败必须如实报 failed。
    if (pointerBefore.kind === 'present' && pointerBefore.workspaceKey === workspaceKey) {
      const pointer = clearPointerIfOurs(target, workspaceKey) ? 'cleared' : 'failed';
      return { record, pointer, pointerWrites: counted.writes() };
    }
    return { record, pointer: 'untouched', pointerWrites: counted.writes() };
  }

  const repair = pointerNeedsRepair(target, workspaceKey);
  if (repair === 'unknown') return { record, pointer: 'failed', pointerWrites: counted.writes() };
  if (repair === 'ok') {
    return {
      record,
      pointer: record.wroteRecord ? 'confirmed' : 'untouched',
      pointerWrites: counted.writes(),
    };
  }
  const finalDigest = readUnsavedMarks(target, workspaceKey).commit?.digest ?? intent.digest;
  const ok = writePointer(target, workspaceKey, finalDigest, meta);
  return { record, pointer: ok ? 'repaired' : 'failed', pointerWrites: counted.writes() };
}

/** 底层删除：必须提供预期证据，读回确认；本轮不自动调用。 */
export function deleteUnsavedMarks(
  storage: StorageLike | null,
  workspaceKey: string,
  expected: { digest: string; txn: string | null },
): boolean {
  const key = unsavedMarkKey(workspaceKey);
  if (key === null || !storageHealthy(storage) || !isTxn(expected.txn)) return false;
  const stored = readUnsavedMarks(storage, workspaceKey);
  if (stored.kind !== 'present' || !stored.writable
      || stored.commit?.digest !== expected.digest
      || stored.commit?.txn !== expected.txn) return false;
  try {
    storage?.removeItem(key);
  } catch {
    return false;
  }
  return readUnsavedMarks(storage, workspaceKey).kind === 'absent';
}

function isUnfinished(item: MovingEntry): boolean {
  return item.phase === 'planned' || item.phase === 'record-verified' || item.phase === 'blocked';
}

/** 候选日志必须通过与 readMoving 完全相同的校验路径。 */
function validMovingCandidate(entries: readonly MovingEntry[], savedAt: string): boolean {
  const raw = JSON.stringify({ version: MARKS_VERSION, savedAt, entries });
  const check = readMoving(snapshotStorage({ [MARKS_MOVING_KEY]: raw }));
  return check.kind === 'present' && check.entries.length === entries.length;
}

/** 只维护日志结构，不实现迁移调度、链解析或 superseded 判定。 */
export function upsertMovingEntry(storage: StorageLike | null, candidate: MovingEntry): boolean {
  if (readQuarantine(storage).kind !== 'unset') return false;
  if (!validMovingCandidate([candidate], candidate.ts)) return false;
  const current = readMoving(storage);
  if (current.kind !== 'present' && current.kind !== 'absent') return false;
  const entries = current.kind === 'present' ? [...current.entries] : [];

  const sameTxn = entries.find((item) => item.txn === candidate.txn);
  if (sameTxn) {
    if (sameTxn.from !== candidate.from || sameTxn.to !== candidate.to
        || sameTxn.kind !== candidate.kind) return false;
    if (sameTxn.phase === 'done' && candidate.phase !== 'done') return false;
    const conflict = entries.some((item) => item !== sameTxn && isUnfinished(item)
      && item.from === candidate.from && item.to === candidate.to);
    if (conflict) return false;
    const index = entries.indexOf(sameTxn);
    entries[index] = candidate;
  } else {
    if (entries.some((item) => isUnfinished(item)
        && item.from === candidate.from && item.to === candidate.to)) return false;
    if (entries.length >= MAX_MOVING) {
      // superseded 优先、done 次之；各阶段内部按 ts 最旧优先。
      const removable = [
        ...entries.filter((item) => item.phase === 'superseded').sort((a, b) => a.ts.localeCompare(b.ts)),
        ...entries.filter((item) => item.phase === 'done').sort((a, b) => a.ts.localeCompare(b.ts)),
      ];
      while (entries.length >= MAX_MOVING && removable.length > 0) {
        const victim = removable.shift()!;
        entries.splice(entries.indexOf(victim), 1);
      }
    }
    if (entries.length >= MAX_MOVING) return false;
    entries.push(candidate);
  }

  const done = entries.filter((item) => item.phase === 'done').sort((a, b) => a.ts.localeCompare(b.ts));
  for (const item of done.slice(0, Math.max(0, done.length - MAX_DONE))) {
    entries.splice(entries.indexOf(item), 1);
  }
  const savedAt = nowIso();
  if (!validMovingCandidate(entries, savedAt)) return false;
  const raw = JSON.stringify({ version: MARKS_VERSION, savedAt, entries });
  try {
    storage?.setItem(MARKS_MOVING_KEY, raw);
  } catch {
    return false;
  }
  const after = readMoving(storage);
  return after.kind === 'present' && JSON.stringify(after.entries) === JSON.stringify(entries);
}

/** 全局 tombstone 预算裁剪；只删 done，返回实际淘汰条数。 */
export function pruneDoneTombstones(storage: StorageLike | null): number {
  const guard = readGuardSnapshot(storage);
  if (!snapshotHealthy(guard)) return 0;
  const current = guard.moving;
  if (current.kind !== 'present') return 0;
  const done = current.entries.filter((item) => item.phase === 'done').sort((a, b) => a.ts.localeCompare(b.ts));
  const victims = done.slice(0, Math.max(0, done.length - MAX_DONE));
  if (victims.length === 0) return 0;
  const entries = current.entries.filter((item) => !victims.includes(item));
  const savedAt = nowIso();
  if (!validMovingCandidate(entries, savedAt)) return 0;
  try {
    storage?.setItem(MARKS_MOVING_KEY, JSON.stringify({ version: MARKS_VERSION, savedAt, entries }));
  } catch {
    return 0;
  }
  const after = readMoving(storage);
  // 校验完整条目内容，不只是条数（写后被同数量不同内容替换也必须失败）。
  return after.kind === 'present'
    && JSON.stringify(after.entries) === JSON.stringify(entries) ? victims.length : 0;
}

export type QuarantineResult = { ok: true; existing: boolean } | { ok: false; reason: 'unavailable' | 'quota' | 'conflict' };

/** 旁置损坏原文：已存在同内容则幂等，不同内容保留最早样本并报冲突。 */
export function quarantineMoving(storage: StorageLike | null, raw: string): QuarantineResult {
  if (storage === null) return { ok: false, reason: 'unavailable' };
  let existing: string | null;
  try {
    existing = storage.getItem(MARKS_MOVING_CORRUPT_KEY);
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  if (existing !== null) {
    return existing === raw ? { ok: true, existing: true } : { ok: false, reason: 'conflict' };
  }
  try {
    storage.setItem(MARKS_MOVING_CORRUPT_KEY, raw);
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  let readBack: string | null;
  try {
    readBack = storage.getItem(MARKS_MOVING_CORRUPT_KEY);
  } catch {
    return { ok: false, reason: 'quota' };
  }
  return readBack === raw ? { ok: true, existing: false } : { ok: false, reason: 'quota' };
}

export type RebuildResult = { ok: true } | { ok: false; reason: 'unavailable' | 'quota' | 'verify-failed' };

const REPAIRABLE_REASONS: readonly MovingInvalidReason[] = ['parse', 'shape', 'too-large'];

/**
 * 重建空日志：写入 + 读回；不自动解除隔离。
 * 不可绕过的双前置：旁置样本必须与 damagedRaw 逐字节一致，且当前日志仍是同一份可修复损坏原文。
 */
export function rebuildMovingFromScratch(storage: StorageLike | null, damagedRaw: string): RebuildResult {
  if (storage === null) return { ok: false, reason: 'unavailable' };
  const sample = readQuarantine(storage);
  if (sample.kind !== 'present' || sample.raw !== damagedRaw) {
    return { ok: false, reason: 'unavailable' };
  }
  const damaged = readMoving(storage);
  if (damaged.kind !== 'invalid'
      || !REPAIRABLE_REASONS.includes(damaged.reason)
      || damaged.raw !== damagedRaw) {
    return { ok: false, reason: 'unavailable' };
  }
  const raw = JSON.stringify({ version: MARKS_VERSION, savedAt: nowIso(), entries: [] });
  try {
    storage.setItem(MARKS_MOVING_KEY, raw);
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  const after = readMoving(storage);
  if (after.kind !== 'present' || after.entries.length !== 0) {
    return { ok: false, reason: 'verify-failed' };
  }
  return { ok: true };
}

export type RepairJournalResult =
  | { ok: true; quarantined: true }
  | { ok: false; stage: 'quarantine' | 'write' | 'verify'; reason: 'unavailable' | 'quota' | 'conflict' | 'verify-failed' };

/** 损坏日志修复的唯一入口；任一阶段失败都返回精确阶段。 */
export function repairJournal(storage: StorageLike | null, raw: string): RepairJournalResult {
  const current = readMoving(storage);
  if (current.kind !== 'invalid'
      || !REPAIRABLE_REASONS.includes(current.reason)
      || current.raw !== raw) {
    return { ok: false, stage: 'quarantine', reason: 'conflict' };
  }
  const quarantined = quarantineMoving(storage, raw);
  if (!quarantined.ok) {
    return { ok: false, stage: 'quarantine', reason: quarantined.reason };
  }
  // 旁置"成功"还不够：再读一次确认样本逐字节一致，才允许触发重建。
  const sample = readQuarantine(storage);
  if (sample.kind !== 'present' || sample.raw !== raw) {
    return { ok: false, stage: 'quarantine', reason: 'quota' };
  }
  const rebuilt = rebuildMovingFromScratch(storage, raw);
  if (!rebuilt.ok) {
    if (rebuilt.reason === 'verify-failed') return { ok: false, stage: 'verify', reason: 'verify-failed' };
    return { ok: false, stage: 'write', reason: rebuilt.reason };
  }
  return { ok: true, quarantined: true };
}
