import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

export const EXTERNAL_CHANGE_HINT =
  '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。';

test('T74-S01 fixed external-change hint copy is exact and does not claim interception or auto-sync', async () => {
  const input = await import('../../../../apps/terminal/src/terminal-input.ts');
  assert.equal(input.TERMINAL_COPY.externalChangeHint, EXTERNAL_CHANGE_HINT);
  assert.match(EXTERNAL_CHANGE_HINT, /^提示：/);
  for (const claim of ['会拦截', '将拦截', '自动合并', '自动回收']) {
    assert.equal(EXTERNAL_CHANGE_HINT.includes(claim), false, 'copy must not claim ' + claim);
  }
  assert.doesNotMatch(EXTERNAL_CHANGE_HINT, /将自动|已自动/);
  assert.match(EXTERNAL_CHANGE_HINT, /不经过回收区/, 'copy must disclose bypass of trash');
  assert.match(EXTERNAL_CHANGE_HINT, /不会自动同步编辑器草稿/, 'copy must disclose draft non-sync');
  assert.equal((EXTERNAL_CHANGE_HINT.match(/自动同步/g) || []).length, 1,
    'only the negated non-sync statement may mention auto-sync');
  // Existing copy remains intact.
  assert.equal(input.TERMINAL_COPY.emptyTitle, '暂无终端会话');
  assert.equal(input.TERMINAL_COPY.settingsSaveButton, '保存');
  assert.equal(input.TERMINAL_COPY.defaultOperationError, '操作未完成，请稍后重试');
});

test('T74-S02 ExternalChangeHint is a pure display component with stable anchor and fixed copy', () => {
  const source = read('apps/terminal/src/components/ExternalChangeHint.tsx');
  assert.match(source, /import\s*\{\s*TERMINAL_COPY\s*\}\s*from\s*['"]\.\.\/terminal-input(?:\.ts)?['"]/);
  assert.match(source, /export\s+function\s+ExternalChangeHint\s*\(\s*\)/);
  assert.match(source, /className="ws-terminal__external-hint"/);
  assert.match(source, /data-testid="terminal-external-hint"/);
  assert.match(source, /role="note"/);
  assert.match(source, /\{TERMINAL_COPY\.externalChangeHint\}/);
  assert.match(source, /<p[\s\S]*<\/p>/);
  for (const forbidden of [
    /useState|useEffect|useRef|useMemo|useCallback/,
    /\bprops\b/,
    /\bfetch\s*\(/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /postMessage/,
    /innerHTML|dangerouslySetInnerHTML/,
    /\bconsole\s*\./,
    /\bwindow\b|\bdocument\b/,
    /https?:\/\//,
    /from\s+['"]react['"]/
  ]) {
    assert.doesNotMatch(source, forbidden, 'ExternalChangeHint contains forbidden ' + forbidden);
  }
});

test('T74-S03 hint renders in terminal empty state and new-session panel only, without touching settings or session logic', () => {
  const viewport = read('apps/terminal/src/components/TerminalViewport.tsx');
  assert.match(viewport, /import\s*\{\s*ExternalChangeHint\s*\}\s*from\s*['"]\.\/ExternalChangeHint(?:\.tsx)?['"]/);
  const emptyStart = viewport.indexOf('props.empty ? (');
  const emptyEnd = viewport.indexOf(') : props.children', emptyStart);
  assert.ok(emptyStart >= 0 && emptyEnd > emptyStart, 'empty branch must remain present');
  const emptyBlock = viewport.slice(emptyStart, emptyEnd);
  const pageOwnedIndex = emptyBlock.indexOf('TERMINAL_COPY.pageOwnedHint');
  const hintIndex = emptyBlock.indexOf('<ExternalChangeHint />');
  assert.ok(pageOwnedIndex >= 0 && hintIndex > pageOwnedIndex, 'empty state hint must follow existing hints');
  assert.equal((viewport.match(/<ExternalChangeHint \/>/g) || []).length, 1, 'empty state renders exactly one hint');
  assert.ok(viewport.indexOf('<ExternalChangeHint />') < emptyEnd, 'hint must stay inside the empty branch');

  const panel = read('apps/terminal/src/components/NewSessionPanel.tsx');
  assert.match(panel, /import\s*\{\s*ExternalChangeHint\s*\}\s*from\s*['"]\.\/ExternalChangeHint(?:\.tsx)?['"]/);
  assert.equal((panel.match(/<ExternalChangeHint \/>/g) || []).length, 1, 'new-session panel renders exactly one hint');
  const panelAnchor = panel.indexOf('terminal-new-project-hint');
  const panelHint = panel.indexOf('<ExternalChangeHint />');
  const actions = panel.indexOf('ws-terminal__panel-actions');
  assert.ok(panelAnchor >= 0 && panelHint > panelAnchor && panelHint < actions,
    'new-session hint must sit between project/config hint and actions');
  // Default project/profile selection logic remains driven by existing constants.
  assert.match(panel, /projectFollowHint/);
  assert.match(panel, /projectDefaultHint/);

  for (const rel of [
    'apps/terminal/src/App.tsx',
    'apps/terminal/src/terminal-client.ts',
    'apps/terminal/src/xterm-controller.ts',
    'apps/terminal/src/components/SettingsPanel.tsx'
  ]) {
    const source = read(rel);
    for (const forbidden of [/externalChangeHint/, /ExternalChangeHint/, /terminal-external-hint/]) {
      assert.doesNotMatch(source, forbidden, rel + ' must not own external hint logic');
    }
  }
  const input = read('apps/terminal/src/terminal-input.ts');
  assert.equal((input.match(/externalChangeHint/g) || []).length, 1,
    'externalChangeHint must appear once in fixed copy');
  for (const forbidden of [/\bwindow\b|\bdocument\b/, /\bfetch\s*\(/, /\blocalStorage\b/, /\bsessionStorage\b/, /\bconsole\s*\./]) {
    assert.doesNotMatch(input, forbidden, 'terminal-input must stay pure');
  }
});

test('T74-S04 external hint style is regular wrapping text and does not alter layout or focus rules', () => {
  const css = read('apps/terminal/src/styles.css');
  const match = /\.ws-terminal__external-hint\s*\{([^}]*)\}/.exec(css);
  assert.ok(match, 'missing .ws-terminal__external-hint rule');
  const block = match[1];
  assert.match(block, /margin:\s*0;/);
  assert.match(block, /color:\s*var\(--ws-term-muted\);/);
  assert.match(block, /font-size:\s*\d+px;/);
  assert.match(block, /line-height:\s*1\.6;/);
  assert.match(block, /overflow-wrap:\s*anywhere;/);
  assert.doesNotMatch(block, /position:\s*(absolute|fixed)|display:\s*none|z-index/);
  assert.match(css, /\.ws-terminal__empty-hint\s*\{/);
  assert.match(css, /\.ws-terminal__panel-hint/);
  assert.match(css, /:focus-visible\s*\{/);
});

test('T74-S05 native approval copy, contracts, host extensions and terminal client boundaries stay unchanged', () => {
  const approval = read('plugins/terminal/host/terminal-local-approval.ts');
  assert.match(approval, /'WeaveSpace - 终端执行授权'/);
  assert.match(approval, /终端以当前操作系统用户权限运行/);
  assert.match(approval, /本授权不授予 AI 自动执行权限/);
  for (const forbidden of [/回收区/, /编辑器草稿/, /externalChangeHint/, /terminal-external-hint/]) {
    assert.doesNotMatch(approval, forbidden, 'native approval copy must stay unchanged');
  }
  for (const rel of [
    'packages/contracts/terminal.ts',
    'plugins/terminal/host/terminal-extension.ts',
    'plugins/terminal/host/terminal-console.ts',
    'plugins/terminal/host/terminal-wire.ts',
    'apps/server/src/server.ts',
    'apps/server/src/terminal-startup.ts'
  ]) {
    const source = read(rel);
    for (const forbidden of [/externalChangeHint/, /ExternalChangeHint/, /terminal-external-hint/]) {
      assert.doesNotMatch(source, forbidden, rel + ' must not change for external hint');
    }
  }
  const client = read('apps/terminal/src/terminal-client.ts');
  assert.doesNotMatch(client, /externalChangeHint|terminal-external-hint/);
  const controller = read('apps/terminal/src/xterm-controller.ts');
  assert.match(controller, /scrollback:\s*500/);
  assert.match(controller, /allowProposedApi:\s*false/);
});
