import {
  LAYOUT_TREE_VERSION,
  validateLayoutTree,
  type LayoutNode,
  type LayoutOrientation,
  type LayoutTree,
} from './layout-tree.ts';
import { visibleGroupIds } from './workspace-view-groups.ts';
import type { WorkspaceState } from './types.ts';

export const LAYOUT_PRESETS_STORAGE_KEY = 'ws:preferences:v1:layout-presets';
const MAX_PRESETS = 12;
const MAX_STORAGE_BYTES = 16 * 1024;
const MAX_NAME_LENGTH = 32;
const MAX_LAYOUT_DEPTH = 8;
const MAX_LAYOUT_PANES = 16;

export type LayoutPresetShape =
  | { readonly type: 'pane' }
  | {
      readonly type: 'split';
      readonly orientation: LayoutOrientation;
      readonly ratio: number;
      readonly children: readonly [LayoutPresetShape, LayoutPresetShape];
    };

export interface LayoutPreset {
  readonly name: string;
  readonly shape: LayoutPresetShape;
}

export interface LayoutPresetStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type LayoutPresetSaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'invalid-name' | 'invalid-layout' | 'limit' | 'unavailable' | 'corrupt' };

export type InstantiateLayoutPresetResult =
  | { readonly ok: true; readonly tree: LayoutTree; readonly groupIds: readonly string[] }
  | { readonly ok: false; readonly reason: 'invalid-layout' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 &&
    value.trim().length <= MAX_NAME_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
}

function cloneShape(shape: LayoutPresetShape): LayoutPresetShape {
  if (shape.type === 'pane') return { type: 'pane' };
  return {
    type: 'split',
    orientation: shape.orientation,
    ratio: shape.ratio,
    children: [cloneShape(shape.children[0]), cloneShape(shape.children[1])],
  };
}

export function parseShape(value: unknown): LayoutPresetShape | null {
  let panes = 0;
  function visit(node: unknown, depth: number): LayoutPresetShape | null {
    if (depth > MAX_LAYOUT_DEPTH || !isRecord(node) || typeof node.type !== 'string') return null;
    if (node.type === 'pane') {
      if (!exactKeys(node, ['type']) || ++panes > MAX_LAYOUT_PANES) return null;
      return { type: 'pane' };
    }
    if (node.type !== 'split' || !exactKeys(node, ['type', 'orientation', 'ratio', 'children'])) return null;
    if ((node.orientation !== 'horizontal' && node.orientation !== 'vertical') ||
        typeof node.ratio !== 'number' || !Number.isFinite(node.ratio) ||
        node.ratio < 0.1 || node.ratio > 0.9 ||
        !Array.isArray(node.children) || node.children.length !== 2) return null;
    const first = visit(node.children[0], depth + 1);
    if (first === null) return null;
    const second = visit(node.children[1], depth + 1);
    if (second === null) return null;
    return {
      type: 'split',
      orientation: node.orientation,
      ratio: node.ratio,
      children: [first, second],
    };
  }
  const parsed = visit(value, 1);
  return parsed !== null && panes >= 1 ? parsed : null;
}

function shapeFromNode(node: LayoutNode): LayoutPresetShape {
  if (node.type === 'pane') return { type: 'pane' };
  return {
    type: 'split',
    orientation: node.orientation,
    ratio: node.ratio,
    children: [shapeFromNode(node.children[0]), shapeFromNode(node.children[1])],
  };
}

/** Capture only pane arrangement and split ratios; never persist group/document identities. */
export function captureLayoutPresetShape(tree: LayoutTree): LayoutPresetShape | null {
  if (validateLayoutTree(tree) !== null) return null;
  return shapeFromNode(tree.root);
}

function decodePresets(raw: string): readonly LayoutPreset[] | null {
  if (raw.length > MAX_STORAGE_BYTES) return null;
  try {
    const root: unknown = JSON.parse(raw);
    if (!isRecord(root) || !exactKeys(root, ['version', 'presets']) ||
        root.version !== 1 || !Array.isArray(root.presets) || root.presets.length > MAX_PRESETS) return null;
    const names = new Set<string>();
    const presets: LayoutPreset[] = [];
    for (const value of root.presets) {
      if (!isRecord(value) || !exactKeys(value, ['name', 'shape']) || !validName(value.name)) return null;
      const name = value.name.trim();
      const normalized = name.toLocaleLowerCase();
      if (names.has(normalized)) return null;
      names.add(normalized);
      const shape = parseShape(value.shape);
      if (shape === null) return null;
      presets.push(Object.freeze({ name, shape }));
    }
    return Object.freeze(presets);
  } catch {
    return null;
  }
}

export function createLayoutPresetStore(storage: LayoutPresetStorage | null) {
  let presets: readonly LayoutPreset[] = Object.freeze([]);
  let healthy = storage !== null;
  if (storage) {
    try {
      const raw = storage.getItem(LAYOUT_PRESETS_STORAGE_KEY);
      if (raw !== null) {
        const decoded = decodePresets(raw);
        if (decoded === null) healthy = false;
        else presets = decoded;
      }
    } catch {
      healthy = false;
    }
  }

  function list(): readonly LayoutPreset[] {
    return Object.freeze(presets.map((preset) => Object.freeze({
      name: preset.name,
      shape: cloneShape(preset.shape),
    })));
  }

  function write(next: readonly LayoutPreset[]): boolean {
    if (!storage || !healthy || next.length > MAX_PRESETS) return false;
    const raw = JSON.stringify({ version: 1, presets: next });
    if (raw.length > MAX_STORAGE_BYTES) return false;
    try {
      storage.setItem(LAYOUT_PRESETS_STORAGE_KEY, raw);
      presets = Object.freeze(next.map((preset) => Object.freeze({
        name: preset.name,
        shape: cloneShape(preset.shape),
      })));
      return true;
    } catch {
      return false;
    }
  }

  function save(nameInput: string, tree: LayoutTree): LayoutPresetSaveResult {
    if (!healthy || !storage) return { ok: false, reason: 'unavailable' };
    if (!validName(nameInput)) return { ok: false, reason: 'invalid-name' };
    const shape = captureLayoutPresetShape(tree);
    if (shape === null) return { ok: false, reason: 'invalid-layout' };
    const name = nameInput.trim();
    const existing = presets.findIndex((preset) => preset.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing < 0 && presets.length >= MAX_PRESETS) return { ok: false, reason: 'limit' };
    const next = [...presets];
    const preset = Object.freeze({ name, shape });
    if (existing < 0) next.push(preset);
    else next[existing] = preset;
    return write(next) ? { ok: true } : { ok: false, reason: 'unavailable' };
  }

  function remove(name: string): boolean {
    if (!healthy || !storage) return false;
    const next = presets.filter((preset) => preset.name.toLocaleLowerCase() !== name.toLocaleLowerCase());
    if (next.length === presets.length) return false;
    return write(next);
  }

  return { list, save, remove, available: () => healthy && storage !== null };
}

function nextIdentity(prefix: string, used: Set<string>): string {
  let max = 0;
  for (const id of used) {
    if (!id.startsWith(prefix)) continue;
    const suffix = id.slice(prefix.length);
    if (!/^[0-9]+$/.test(suffix)) continue;
    const value = Number(suffix);
    if (value > max) max = value;
  }
  const next = `${prefix}${max + 1}`;
  used.add(next);
  return next;
}

function collectNodeIds(node: LayoutNode, into: Set<string>): void {
  into.add(node.nodeId);
  if (node.type === 'split') {
    collectNodeIds(node.children[0], into);
    collectNodeIds(node.children[1], into);
  }
}

/** Rebind a stored shape to this session's current groups; no document membership is stored. */
export function instantiateLayoutPreset(
  shapeInput: LayoutPresetShape,
  state: WorkspaceState,
): InstantiateLayoutPresetResult {
  const shape = parseShape(shapeInput);
  if (shape === null) return { ok: false, reason: 'invalid-layout' };
  const paneCount = countPanes(shape);
  const visible = visibleGroupIds(state.layoutTree);
  const orderedGroups = [...visible, ...Object.keys(state.viewGroups).filter((id) => !visible.includes(id))];
  const groupIds = [...orderedGroups.slice(0, paneCount)];
  const usedGroups = new Set(Object.keys(state.viewGroups));
  while (groupIds.length < paneCount) groupIds.push(nextIdentity('group:', usedGroups));

  const usedNodes = new Set<string>();
  collectNodeIds(state.layoutTree.root, usedNodes);
  let groupIndex = 0;
  function build(node: LayoutPresetShape): LayoutNode {
    if (node.type === 'pane') {
      return { type: 'pane', nodeId: nextIdentity('pane:', usedNodes), groupId: groupIds[groupIndex++] };
    }
    const nodeId = nextIdentity('split:', usedNodes);
    const first = build(node.children[0]);
    const second = build(node.children[1]);
    return { type: 'split', nodeId, orientation: node.orientation, ratio: node.ratio, children: [first, second] };
  }
  const tree: LayoutTree = { version: LAYOUT_TREE_VERSION, root: build(shape) };
  if (validateLayoutTree(tree) !== null) return { ok: false, reason: 'invalid-layout' };
  return { ok: true, tree, groupIds: Object.freeze(groupIds) };
}

function countPanes(shape: LayoutPresetShape): number {
  if (shape.type === 'pane') return 1;
  return countPanes(shape.children[0]) + countPanes(shape.children[1]);
}
