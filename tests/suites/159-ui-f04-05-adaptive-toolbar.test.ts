import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const toolbar = () => read('apps/shell/src/components/DocumentToolbar.tsx');
const shell = () => read('apps/shell/src/layout/ShellLayout.tsx');
const page = () => read('apps/shell/src/layout/ProjectWorkbenchPage.tsx');
const docbar = () => read('apps/shell/src/components/OpenedDocumentsBar.tsx');
const groupTabs = () => read('apps/shell/src/components/GroupTabStrip.tsx');
const css = () => read('apps/shell/src/styles/shell.css');

test('F05T-01 toolbar exposes a typed document switcher slot in its single header row', () => {
  const source = toolbar();
  assert.match(source, /export function DocumentToolbar\(\{\s*documentSwitcher\s*\}:\s*\{\s*documentSwitcher:\s*ReactNode\s*\}\)/);
  assert.match(source, /className="toolbar__documents">\{documentSwitcher\}/);
});

test('F05T-02 contributed workbench composes OpenedDocumentsBar into the toolbar instead of a second header row', () => {
  const source = page();
  assert.doesNotMatch(shell(), /<(?:DocumentToolbar|OpenedDocumentsBar)\b/);
  assert.match(source, /<DocumentToolbar\s+documentSwitcher=\{<OpenedDocumentsBar\s*\/>\}\s*\/>/);
  assert.doesNotMatch(source, /<OpenedDocumentsBar\s*\/>\s*<div className="ws-dock-workspace">/);
});

test('F05T-03 save action keeps the focused ViewInstance source guard', () => {
  const source = toolbar();
  assert.match(source, /captureEditSource\(state,\s*activeTab\.docId,\s*focusedInstanceId\)/);
  assert.match(source, /actions\.saveTab\(activeTab\.docId,\s*saveSource\)/);
  assert.doesNotMatch(source, /actions\.saveTab\(activeTab\.docId\s*\)/);
});

test('F05T-04 Quick File remains read-only and removes the save entry while visible', () => {
  const source = toolbar();
  assert.match(source, /isQuickFileVisible\(quick\.state\)/);
  assert.match(source, /quickVisible\s*\?/);
  assert.match(source, /只读预览/);
});

test('F05T-05 OpenedDocumentsBar remains a document-management projection, not a second editor tab list', () => {
  const source = docbar();
  assert.match(source, /openedDocuments\(state\)/);
  assert.match(source, /quickOpenedDocumentView\(state,\s*row\)/);
  assert.match(source, /actions\.activateView\(target\)/);
  assert.match(source, /actions\.activateDocument\(row\.docId\)/);
  assert.match(source, /actions\.closeTab\(row\.docId\)/);
  assert.match(source, /role="group" aria-label="已打开文档快选"/);
  assert.doesNotMatch(source, /role="tablist"/);
});

test('F05T-06 actual editor tabs remain scoped to each ViewGroup', () => {
  const source = groupTabs();
  const paneTabs = read('apps/shell/src/resource-views/pane-subject.ts');
  assert.match(source, /useMixedPane\(groupId\)/);
  assert.match(source, /const \{rows\}\s*=\s*useMixedPane\(groupId\)/);
  assert.match(paneTabs, /mixedPaneTabs\(/);
  assert.match(paneTabs, /groupTabRows\(group,\s*ws\.viewInstances,\s*ws\.tabs,\s*ws\.projects\)/);
  assert.match(source, /actions\.activateView\(row\.viewInstanceId\)/);
  assert.match(source, /actions\.closeView\(row\.viewInstanceId\)/);
  assert.match(source, /ResourcePaneTab/);
  assert.doesNotMatch(source, /state\.tabs\.(map|filter|slice)/);
  assert.doesNotMatch(source, /openedDocuments\(/);
});

test('F05T-07 wide header has context / documents / actions grid areas', () => {
  const source = css();
  assert.match(source, /grid-template-areas:\s*"context documents actions"/);
  assert.match(source, /\.toolbar__documents\s*\{\s*grid-area:\s*documents/);
  assert.match(source, /\.toolbar__documents \.docbar/);
});

test('F05T-08 narrow header moves documents to a second row without hiding the controls', () => {
  const source = css();
  assert.match(source, /@container workbench-head\s*\(max-width:\s*640px\)/);
  assert.match(source, /grid-template-areas:\s*"context actions"\s*"documents documents"/);
  assert.match(source, /\.toolbar__documents \.docbar[\s\S]*?border-inline-start:\s*0/);
});

test('F05T-09 doc menu remains anchored inside the composed header and cannot be clipped by its strip', () => {
  const source = css();
  assert.match(source, /\.toolbar__documents \.docmenu/);
  assert.match(source, /\.toolbar__documents \.docbar:has\(\.docmenu\)\s*\{\s*position:\s*static/);
  assert.match(source, /\.toolbar\s*\{[^}]*z-index:\s*41/);
});

test('F05T-10 document quick-select stays horizontally scrollable and does not cause page overflow', () => {
  const source = css();
  assert.match(source, /\.docbar__strip\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*auto hidden/);
  assert.match(source, /\.toolbar__documents\s*\{[^}]*min-width:\s*0/);
});


test('F05T-11 toolbar internal groups preserve horizontal flex and project ellipsis',()=>{
 const source=css();
 assert.match(source,/\.toolbar__left,\s*\.toolbar__right\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*flex-wrap:\s*nowrap/);
 assert.match(source,/\.toolbar__project\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/);
});


test('F05T-12 document Markdown preview fills its pane without fixed character width',()=>{
 const source=css();
 assert.match(source,/\.preview \.markdown\s*\{[^}]*width:\s*100%[^}]*min-width:\s*0[^}]*max-width:\s*none/);
 assert.doesNotMatch(source,/\.preview \.markdown\s*\{[^}]*max-width:\s*76ch/);
 assert.match(source,/\.preview \.markdown pre\s*\{[^}]*max-width:\s*100%[^}]*overflow-x:\s*auto/);
});
