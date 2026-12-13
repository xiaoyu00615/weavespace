/**
 * HF-06-03: workbench-local clipboard intents. No filesystem, browser clipboard,
 * persistence, or network access. A paste is a new explicit intent, not authority.
 * Cut must use the existing move transaction; copy must use an independent
 * no-overwrite Host/Storage transaction. This module does neither operation.
 */
import {
  captureStructureIntent,
  structureIntentProblem,
  structureIntentScopeProblem,
  type StructureIntent,
  type StructureIdentityState,
} from './structure-intent.ts';
import { structureTargetCheck } from './structure-change.ts';
import type { StructureWorld } from './structure-ownership.ts';
import {
  entryNameOf, parentDirOfEntry, validateParentDir,
} from '../../../../packages/storage/entry-name.ts';

export type ClipboardOperation = 'copy' | 'cut';
export type ClipboardIdentity = Readonly<{ anchor: string | null; verification: StructureIdentityState }>;
export interface FileClipboardEntry {
  readonly operation: ClipboardOperation;
  readonly source: StructureIntent;
}

type Refusal = { ok: false; reason: string };
type CaptureResult = { ok: true; entry: FileClipboardEntry } | Refusal;

export function captureFileClipboard(
  operation: ClipboardOperation,
  input: Parameters<typeof captureStructureIntent>[0],
): CaptureResult {
  const path = validateParentDir(input.sourcePath);
  if (!path.ok || !path.value || path.value !== input.sourcePath) {
    return { ok: false, reason: '剪贴板源路径不合法' };
  }
  if (input.world.mode !== 'live' || input.world.workspaceMode !== 'multi' || !input.world.workspaceKey) {
    return { ok: false, reason: '需要已授权的真实项目' };
  }
  if (operation === 'copy' && input.entryKind !== 'file') {
    return { ok: false, reason: '暂不支持递归复制文件夹' };
  }
  const captured = captureStructureIntent(input);
  if (!captured.ok) return captured;
  return { ok: true, entry: Object.freeze({ operation, source: captured.intent }) };
}

export interface FilePastePlan {
  readonly operation: ClipboardOperation;
  readonly source: StructureIntent;
  readonly targetParentDir: string;
  readonly targetName: string;
  readonly targetAnchor: string;
}
export type FilePasteResult = { ok: true; plan: FilePastePlan } | Refusal;

/** Every paste explicitly freezes the target identity and rechecks the old source. */
export function planFileClipboardPaste(input: {
  readonly entry: FileClipboardEntry;
  readonly world: StructureWorld;
  readonly currentSource: ClipboardIdentity;
  readonly targetProjectId: string;
  readonly targetParentDir: string;
  readonly targetIdentity: ClipboardIdentity;
  readonly targetName?: string;
  readonly sessionId: number;
}): FilePasteResult {
  const { entry } = input;
  const { source } = entry;
  const scope = structureIntentScopeProblem({ intent: source, current: input.world });
  if (scope) return { ok: false, reason: scope };
  if (input.targetProjectId !== source.projectId) {
    return { ok: false, reason: '当前版本不支持跨项目粘贴' };
  }
  const changed = structureIntentProblem({ intent: source, current: input.currentSource });
  if (changed) return { ok: false, reason: changed };
  const target = validateParentDir(input.targetParentDir);
  if (!target.ok || target.value !== input.targetParentDir) {
    return { ok: false, reason: '粘贴目标目录不合法' };
  }
  if (input.targetIdentity.verification !== 'verified' || !input.targetIdentity.anchor) {
    return { ok: false, reason: '无法确认粘贴目标文件夹身份' };
  }
  const originalName = entryNameOf(source.sourcePath);
  const targetName = input.targetName ?? originalName;
  if (entry.operation === 'cut' && targetName !== originalName) {
    return { ok: false, reason: '剪切粘贴不隐式改名' };
  }
  if (input.targetParentDir === parentDirOfEntry(source.sourcePath) && targetName === originalName) {
    return { ok: false, reason: entry.operation === 'copy' ? '请为同目录副本指定不同名称' : '源与目标位置相同' };
  }
  const check = structureTargetCheck({
    sourcePath: source.sourcePath,
    entryKind: source.entryKind,
    targetParentDir: input.targetParentDir,
    targetName,
  });
  if (!check.ok) return check;
  return { ok: true, plan: Object.freeze({
    operation: entry.operation,
    source: Object.freeze({ ...source, sessionId: input.sessionId }),
    targetParentDir: input.targetParentDir,
    targetName,
    targetAnchor: input.targetIdentity.anchor,
  }) };
}

/** Late results cannot consume a newer clipboard. Unknown never authorizes replay. */
export function clipboardAfterPaste(
  current: FileClipboardEntry | null,
  submitted: FileClipboardEntry,
  status: 'APPLIED' | 'REJECTED' | 'UNKNOWN',
): FileClipboardEntry | null {
  if (current !== submitted) return current;
  if (status === 'UNKNOWN' || (status === 'APPLIED' && submitted.operation === 'cut')) return null;
  return current;
}
