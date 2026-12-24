import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPluginRuntime, type PluginRuntime } from '../../packages/plugin-runtime/index.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const cap = 'workspace.bottom-panel';
type Panel = { owner: string; key: string; id: string; title: string; order: number; apiVersion: 1; render(input: { readonly visiblePaneCount: number; readonly activeProjectId?: string }): unknown };
type DockModule = {
  BOTTOM_PANEL_CAPABILITY: string;
  MAX_BOTTOM_PANELS: number;
  collectBottomPanels(runtime: Pick<PluginRuntime,'providersOf'|'resolveCapability'>): readonly Panel[];
  renderBottomPanelSafely(panel: Pick<Panel,'render'>, input: { visiblePaneCount: number; activeProjectId?: unknown }): {ok:true;node:unknown}|{ok:false};
  resolveBottomPanelKey(panels: readonly Pick<Panel,'key'>[], requested: string|null): string|null;
};
async function dock(): Promise<DockModule> {
  const url = new URL('../../apps/shell/src/capabilities/bottom-panels.ts', import.meta.url);
  assert.ok(existsSync(url), 'bottom-panel capability module must exist');
  return import(url.href) as Promise<DockModule>;
}
const manifest = (id: string, provides: string[] = [cap]): PluginManifest => ({
  id, provides, version:'0.1.0', apiVersion:'0.1', fileExtensions:[], requires:[],
  requestedPermissions:[], activationEvents:[], entrypoints:{client:'./client.tsx'},
});
const impl = (id = 'status', order = 0) => ({id,title:id,order,apiVersion:1,render:()=>id});
const source = (path: string) => readFileSync(new URL('../../'+path,import.meta.url),'utf8');
async function add(runtime: PluginRuntime, id: string, value: unknown, provides = [cap]) {
  assert.equal(runtime.register(manifest(id, provides), {capabilities:{[cap]:value}}).ok,true);
  await runtime.activate(id);
}

test('F04D-01 only declared ACTIVE exact owners contribute; never borrow fallback implementation', async () => {
  const d = await dock();
  assert.equal(d.BOTTOM_PANEL_CAPABILITY,cap);
  const r = createPluginRuntime();
  await add(r,'example.valid',impl());
  await add(r,'example.missing',undefined);
  await add(r,'example.undeclared',impl(),['file.viewer']);
  r.register(manifest('example.inactive'),{capabilities:{[cap]:impl()}});
  assert.deepEqual(d.collectBottomPanels(r).map(p=>p.key),['example.valid:status']);
  await r.deactivate('example.valid');
  assert.deepEqual(d.collectBottomPanels(r),[]);
  await r.activate('example.valid');
  assert.deepEqual(d.collectBottomPanels(r).map(p=>p.key),['example.valid:status']);
});

test('F04D-02 deterministic order, bounded cardinality, owner-qualified duplicate local IDs', async () => {
  const d = await dock();
  const r = createPluginRuntime();
  for (const [id,order] of [['z',5],['d',0],['c',0],['b',0],['a',0],['first',-1]] as const)
    await add(r,'example.'+id,impl('same',order));
  assert.equal(d.MAX_BOTTOM_PANELS,4);
  assert.deepEqual(d.collectBottomPanels(r).map(p=>p.key),['example.first:same','example.a:same','example.b:same','example.c:same']);
});

test('F04D-03 invalid descriptors, throwing getters and wrong version are contained', async () => {
  const d = await dock();
  const r = createPluginRuntime();
  const bad = Object.defineProperty({},'id',{get(){throw Error('private');}});
  const defs = [null,[],bad,{...impl(),title:' '},{...impl(),title:'x'.repeat(33)},{...impl('BAD')},{...impl(),order:101},{...impl(),order:0.5},{...impl(),apiVersion:2},{...impl(),render:null},impl('healthy')];
  for(const [i,v] of defs.entries()) await add(r,'example.p'+i,v);
  const incompatible = r.register(manifest('example.incompatible',[cap+'@2']),{capabilities:{[cap]:impl()}});
  assert.equal(incompatible.ok,false);
  assert.deepEqual(d.collectBottomPanels(r).map(p=>p.key),['example.p10:healthy']);
});

test('F04D-04 only frozen allowlisted input is delivered, sync errors are local and redacted', async () => {
  const d = await dock();
  const offered = {visiblePaneCount:2,content:'private',path:'private',sessionId:'private',host:'private'};
  assert.deepEqual(d.renderBottomPanelSafely({render: model=>({keys:Object.keys(model),frozen:Object.isFrozen(model),count:model.visiblePaneCount})},offered),
    {ok:true,node:{keys:['visiblePaneCount'],frozen:true,count:2}});
  assert.deepEqual(d.renderBottomPanelSafely({render(){throw Error('private');}},offered),{ok:false});
  const offeredHint = {visiblePaneCount:2,activeProjectId:'project-b',content:'private',path:'private',sessionId:'private',host:'private'};
  assert.deepEqual(d.renderBottomPanelSafely({
    render: model => ({keys:Object.keys(model),frozen:Object.isFrozen(model),count:model.visiblePaneCount,project:model.activeProjectId})
  }, offeredHint), {ok:true,node:{keys:['visiblePaneCount','activeProjectId'],frozen:true,count:2,project:'project-b'}});
  for (const bad of [null, undefined, '', ' project-a', 'a/b', 'a\\b', 'a:b', 'a b ', 'x'.repeat(129), 42, {id:'a'}]) {
    assert.deepEqual(d.renderBottomPanelSafely({
      render: model => ({keys:Object.keys(model),project:model.activeProjectId ?? null})
    }, {visiblePaneCount:1,activeProjectId:bad}), {ok:true,node:{keys:['visiblePaneCount'],project:null}},
      'invalid project hint must be dropped: ' + JSON.stringify(bad));
  }
});

test('F04D-05 selection falls back deterministically when owner disappears, never returns stale key', async () => {
  const d = await dock();
  assert.equal(d.resolveBottomPanelKey([], 'owner:old'),null);
  const panels = [{key:'a:one'},{key:'b:two'}];
  assert.equal(d.resolveBottomPanelKey(panels,null),'a:one');
  assert.equal(d.resolveBottomPanelKey(panels,'b:two'),'b:two');
  assert.equal(d.resolveBottomPanelKey(panels,'old:three'),'a:one');
});

test('F04D-06 Shell mounts a generic Dock; only registry imports the concrete provider', () => {
  assert.match(source('apps/shell/src/layout/ProjectWorkbenchPage.tsx'),/<BottomDock\b/);
  assert.doesNotMatch(source('apps/shell/src/layout/ShellLayout.tsx'),/<BottomDock\b/);
  assert.match(source('apps/shell/src/capabilities/registry.ts'),/collectBottomPanels/);
  assert.match(source('apps/shell/src/capabilities/CapabilityContext.tsx'),/useBottomPanels/);
  const host=source('apps/shell/src/components/dock/BottomDock.tsx');
  assert.match(host,/useBottomPanels/);
  assert.match(host,/BottomPanelContent/);
  assert.doesNotMatch(host,/plugins\/|child_process|\/api\//);
  assert.match(source('apps/shell/src/components/dock/BottomPanelContent.tsx'),/BottomPanelBoundary/);
});

test('F04D-07 built-in demonstration is a separate permission-free provider, not a terminal', () => {
  const m=JSON.parse(source('plugins/dock-status/manifest.json')) as PluginManifest;
  assert.deepEqual(m.provides,[cap]);
  assert.deepEqual(m.requestedPermissions,[]);
  assert.deepEqual(m.fileExtensions,[]);
  assert.match(source('plugins/dock-status/client.tsx'),/workspace\.bottom-panel/);
  assert.match(source('apps/shell/src/capabilities/registry.ts'),/plugins\/dock-status\/client\.tsx/);
});
