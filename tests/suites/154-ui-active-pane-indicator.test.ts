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

test('edge is a neutral inset outline, not a fill or layout border, with a forced-colors fallback', () => {
  const rule=css.match(/^\.pane--active \{([^}]+)\}/m)?.[1];
  assert.ok(rule);
  assert.match(rule,/outline: 2px solid var\(--ws-workbench-pane-current-edge\)/);
  assert.match(rule,/outline-offset: -2px/);
  assert.doesNotMatch(rule,/background|(?:^|\s)border:/);
  assert.match(css,/@media \(forced-colors: active\) \{\s*\.pane--active \{ outline-color: Highlight; \}/);
});
