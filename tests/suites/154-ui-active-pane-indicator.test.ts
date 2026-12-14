import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const component = readFileSync(new URL('../../apps/shell/src/components/SplitWorkspace.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../apps/shell/src/styles/shell.css', import.meta.url), 'utf8');

test('pane current marker follows the same logical focus used for edits and survives pointer and keyboard entry', () => {
  assert.match(component,/const focused = state\.focusedGroupId === groupId/);
  assert.match(component,/onPointerDown=\{focus\}[\s\S]*onFocus=\{focus\}/);
  assert.match(component,/aria-current=\{focused \? 'true' : undefined\}/);
  assert.match(component,/className="pane__current-label"[^>]*>当前<\/span>/);
});

test('quiet one-pixel pane edge, distinct header cue and preserved high-contrast keyboard focus', () => {
  const rule=css.match(/^\.pane--active \{([^}]+)\}/m)?.[1];
  assert.ok(rule);
  assert.match(rule,/outline: 1px solid color-mix\(in srgb, var\(--ws-workbench-pane-current-edge\) 40%, var\(--ws-workbench-chrome-divider\)\)/);
  assert.match(rule,/outline-offset: -1px/);
  assert.doesNotMatch(rule,/background|(?:^|\s)border:/);
  const header=css.match(/^\.pane--active > \.pane__header \{([^}]+)\}/m)?.[1];
  assert.ok(header);assert.match(header,/background: color-mix/);assert.match(header,/box-shadow: inset 0 -2px 0 color-mix/);
  assert.doesNotMatch(header,/(?:^|\s)(?:height|padding|margin|border):/);
  assert.match(css,/@media \(forced-colors: active\) \{\s*\.pane--active \{ outline: 2px solid Highlight; outline-offset: -2px; \}/);
  assert.match(css,/\.pane__title:focus-visible \{ outline: 2px solid var\(--ws-workbench-keyboard-focus\)/);
});
