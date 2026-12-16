import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPluginRuntime } from '../../packages/plugin-runtime/index.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const impl = (id: string, order = 0) => ({ id, title: id, apiVersion: 1, order, render: () => id });
const manifest = (id: string, provides: string[]): PluginManifest => ({
  id, provides, version: '0.1.0', apiVersion: '0.1', fileExtensions: [], requires: [],
  requestedPermissions: [], activationEvents: [], entrypoints: {client: './client.tsx'},
});
const code = (path: string) => readFileSync(new URL('../../'+path, import.meta.url), 'utf8');

test('F02-01 only exact active owners contribute; undeclared or missing implementations never borrow another owner', async () => {
  const { CONTEXT_PANEL_CAPABILITY: cap, collectContextPanels } = await import('../../apps/shell/src/capabilities/context-panels.ts');
  const runtime = createPluginRuntime();
  runtime.register(manifest('example.available', [cap]), {capabilities:{[cap]:impl('summary')}});
  runtime.register(manifest('example.missing', [cap]), {});
  runtime.register(manifest('example.undeclared', ['file.viewer']), {capabilities:{[cap]:impl('rogue')}});
  const owners = ['example.available','example.missing','example.undeclared'];
  await Promise.all(owners.map(id => runtime.activate(id)));
  assert.deepEqual(collectContextPanels(runtime).map(p => p.key), ['example.available:summary']);
  await runtime.deactivate('example.available');
  assert.deepEqual(collectContextPanels(runtime), []);
  await runtime.activate('example.available');
  assert.deepEqual(collectContextPanels(runtime).map(p => p.key), ['example.available:summary']);
});

test('F02-02 cap and ordering are deterministic with equal priority and plugin-local ID collisions', async () => {
  const { CONTEXT_PANEL_CAPABILITY: cap, collectContextPanels, MAX_CONTEXT_PANELS } = await import('../../apps/shell/src/capabilities/context-panels.ts');
  const runtime = createPluginRuntime();
  for (const [id, order] of [['example.z',2],['example.y',0],['example.b',0],['example.a',0],['example.c',0],['example.first',-1]] as const) {
    runtime.register(manifest(id,[cap]), {capabilities:{[cap]:impl('same',order)}});
    await runtime.activate(id);
  }
  assert.equal(MAX_CONTEXT_PANELS,4);
  assert.deepEqual(collectContextPanels(runtime).map(p => p.key), [
    'example.first:same','example.a:same','example.b:same','example.c:same',
  ]);
});

test('F02-03 malformed providers and version mismatches are dropped without hiding healthy providers', async () => {
  const { CONTEXT_PANEL_CAPABILITY: cap, collectContextPanels } = await import('../../apps/shell/src/capabilities/context-panels.ts');
  const runtime = createPluginRuntime();
  const bad = Object.defineProperty({}, 'id', {get(){throw new Error('bad metadata');}});
  for (const [n, def] of [undefined,bad,{...impl('ok'),title:' '},{...impl('with space')},{...impl('other'),order:Infinity},{...impl('other'),apiVersion:2},impl('valid')].entries()) {
    const id = 'example.p'+n;
    runtime.register(manifest(id,[cap]), {capabilities:{[cap]:def}});
    await runtime.activate(id);
  }
  assert.deepEqual(collectContextPanels(runtime).map(p => p.key), ['example.p6:valid']);
});

test('F02-04 panel input strips surplus state; sync renderer exceptions do not expose error content', async () => {
  const { renderContextPanelSafely } = await import('../../apps/shell/src/capabilities/context-panels.ts');
  const offered = { visiblePaneCount:2, content:'private text', path:'/private', host:'private' };
  const ok = renderContextPanelSafely({ ...impl('ok'), render: input => Object.keys(input) }, offered);
  assert.deepEqual(ok, {ok:true, node:['visiblePaneCount']});
  assert.deepEqual(renderContextPanelSafely({...impl('bad'),render(){throw Error('private detail');}}, offered), {ok:false});
});

test('F02-05 Shell uses capability composition and wraps mounts in the pane-local boundary', () => {
  const registry = code('apps/shell/src/capabilities/registry.ts');
  assert.ok(registry.includes('collectContextPanels') && registry.includes('collectSidePanels'));
  const host = code('apps/shell/src/components/side-dock/SideDock.tsx');
  assert.ok(host.includes('useSidePanels') && host.includes('SidePanelContent'));
  assert.match(code('apps/shell/src/layout/ProjectWorkbenchPage.tsx'), /<SideDock\b/);
  assert.doesNotMatch(code('apps/shell/src/layout/ShellLayout.tsx'), /<SideDock\b/);
  assert.ok(code('apps/shell/src/components/ContextPanelContent.tsx').includes('ContextPanelBoundary'));
  assert.ok(code('apps/shell/src/components/side-dock/SidePanelContent.tsx').includes('SidePanelBoundary'));
  const descriptor = JSON.parse(code('plugins/workspace-summary/manifest.json'));
  assert.equal(descriptor.id, 'weavespace.workspace-summary');
  assert.deepEqual(descriptor.requestedPermissions, []);
  assert.deepEqual(descriptor.fileExtensions, []);
  assert.deepEqual(descriptor.provides, ['workspace.side-panel']);
});
