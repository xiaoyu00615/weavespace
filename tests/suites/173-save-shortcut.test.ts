import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isSaveShortcut, type SaveShortcutKeyEvent } from '../../apps/shell/src/commands/save-shortcut.ts';

const event = (overrides: Partial<SaveShortcutKeyEvent> = {}): SaveShortcutKeyEvent => ({
  key: 's',
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  defaultPrevented: false,
  isComposing: false,
  keyCode: 83,
  ...overrides,
});

test('WB-SAVE-01 recognizes Ctrl+S and Cmd+S', () => {
  assert.equal(isSaveShortcut(event()), true);
  assert.equal(isSaveShortcut(event({ ctrlKey: false, metaKey: true })), true);
  assert.equal(isSaveShortcut(event({ key: 'S' })), true);
});

test('WB-SAVE-02 rejects unrelated keys and modified chords', () => {
  assert.equal(isSaveShortcut(event({ key: 'p' })), false);
  assert.equal(isSaveShortcut(event({ ctrlKey: false, metaKey: false })), false);
  assert.equal(isSaveShortcut(event({ altKey: true })), false);
});

test('WB-SAVE-03 does not steal already handled keys or IME composition', () => {
  assert.equal(isSaveShortcut(event({ defaultPrevented: true })), false);
  assert.equal(isSaveShortcut(event({ isComposing: true })), false);
  assert.equal(isSaveShortcut(event({ keyCode: 229 })), false);
});

test('WB-SAVE-04 Shell routes the shortcut through the focused document save guard', () => {
  const toolbar = readFileSync(new URL('../../apps/shell/src/components/DocumentToolbar.tsx', import.meta.url), 'utf8');
  assert.match(toolbar, /isSaveShortcut\(event\)/);
  assert.match(toolbar, /event\.preventDefault\(\)/);
  assert.match(toolbar, /event\.repeat/);
  assert.match(toolbar, /target\.closest\('\[role="dialog"/);
  assert.match(toolbar, /actions\.saveTab\(activeTab\.docId, saveSource\)/);
  assert.match(toolbar, /window\.addEventListener\('keydown', onKeyDown\)/);
  assert.doesNotMatch(toolbar, /window\.print\(/);
});
