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
  digest: string;
  attempts: number;
  phase: MovingPhase;
  degraded: boolean;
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

/** 只检查属性名，不检查字符串内容（buffer.md 是合法文件名）。 */
export function hasForbiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(
      ([key, child]) => FORBIDDEN_KEYS.has(key) || hasForbiddenKey(child),
    );
  }
  return false;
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
  const marks = [...plan.marks];
  const carry = [...plan.carry];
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
  if (!Array.isArray(parsed.marks) || parsed.marks.length > MAX_MARK_ENTRIES
      || !Array.isArray(parsed.carry) || parsed.carry.length > MAX_CARRY) {
    return invalidMarks('shape', raw, true, true);
  }
  if (!isRecord(parsed.commit) || !isDigest(parsed.commit.digest)
      || !(parsed.commit.txn === null || typeof parsed.commit.txn === 'string')
      || typeof parsed.degraded !== 'boolean') {
    return invalidMarks('shape', raw, true, true);
  }
  if (hasForbiddenKey(parsed)
      || !parsed.marks.every(isMark)
      || !parsed.carry.every(isMark)) {
    return invalidMarks('forbidden', raw, true, true);
  }
  if (digestOf(parsed.marks as UnsavedMark[], parsed.carry as UnsavedMark[], parsed.degraded)
      !== parsed.commit.digest) {
    return invalidMarks('shape', raw, true, true);
  }
  if (JSON.stringify(parsed).length > MAX_MARKS_LENGTH) {
    return invalidMarks('too-large', raw, true, true);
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
  if (!isWorkspaceKey(parsed.workspaceKey) || !isDigest(parsed.digest)
      || !isMode(parsed.mode) || !isIsoDate(parsed.savedAt)
      || !Array.isArray(parsed.projects) || parsed.projects.length > 16
      || !parsed.projects.every((p: unknown) => typeof p === 'string')) {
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
  if (!isIsoDate(parsed.savedAt) || !Array.isArray(parsed.entries)
      || parsed.entries.length > MAX_MOVING) {
    return { kind: 'invalid', reason: 'shape', writable: true, raw };
  }
  const validEntry = (value: unknown): value is MovingEntry => {
    if (!isRecord(value)) return false;
    return typeof value.txn === 'string' && value.txn.length > 0
      && (value.kind === 'move' || value.kind === 'seed')
      && isWorkspaceKey(value.from) && isWorkspaceKey(value.to)
      && isIsoDate(value.ts) && isDigest(value.digest)
      && Number.isInteger(value.attempts) && (value.attempts as number) >= 0
      && isPhase(value.phase) && typeof value.degraded === 'boolean';
  };
  if (!parsed.entries.every(validEntry)) {
    return { kind: 'invalid', reason: 'shape', writable: true, raw };
  }
  if (JSON.stringify(parsed).length > MAX_MOVING_LENGTH) {
    return { kind: 'invalid', reason: 'too-large', writable: true, raw };
  }
  return {
    kind: 'present',
    entries: parsed.entries as MovingEntry[],
    savedAt: parsed.savedAt,
    raw,
  };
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
