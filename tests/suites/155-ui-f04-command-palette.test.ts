import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';

const location = new URL('../../apps/shell/src/commands/workbench-commands.ts', import.meta.url);
async function commands() {
  assert.ok(existsSync(location), 'workbench command module must exist');
  return import('../../apps/shell/src/commands/workbench-commands.ts');
}
const projects = { navKey: 'projects' as const, navCollapsed: false, treeCollapsed: false, auxCollapsed: false, trashAvailable: true };
const plugins = { ...projects, navKey: 'plugins' as const };
const chord = { key: 'P', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, repeat: false, isComposing: false, defaultPrevented: false, keyCode: 80 };

test('F04-P01 catalog is stable, unique and limited to existing navigation and layout actions', async () => {
  const c = await commands();
  const rows = c.listWorkbenchCommands(projects);
  assert.deepEqual(rows.map(x => x.id), ['navigate.projects','navigate.trash','navigate.plugins','navigate.diagnostics','layout.navigation','layout.project-sidebar','layout.context-panel']);
  assert.equal(new Set(rows.map(x => x.id)).size, 7);
  assert.equal(c.resolveWorkbenchAction(projects, 'save'), null);
  assert.equal(c.resolveWorkbenchAction(projects, 'delete'), null);
});
test('F04-P02 search supports Chinese, English, multi-term queries and empty results', async () => {
  const c = await commands();
  assert.equal(c.searchWorkbenchCommands(c.listWorkbenchCommands(projects), '  PLUGINS  ')[0]?.id, 'navigate.plugins');
  assert.equal(c.searchWorkbenchCommands(c.listWorkbenchCommands(projects), '回收区')[0]?.id, 'navigate.trash');
  assert.equal(c.searchWorkbenchCommands(c.listWorkbenchCommands(projects), 'context panel')[0]?.id, 'layout.context-panel');
  assert.deepEqual(c.searchWorkbenchCommands(c.listWorkbenchCommands(projects), 'not-a-real-command'), []);
});
test('F04-P03 layout commands are revalidated against the latest page', async () => {
  const c = await commands();
  assert.deepEqual(c.resolveWorkbenchAction(projects, 'layout.project-sidebar'), {type:'TOGGLE_TREE'});
  assert.equal(c.resolveWorkbenchAction(plugins, 'layout.project-sidebar'), null);
  assert.equal(c.resolveWorkbenchAction(plugins, 'layout.context-panel'), null);
  assert.equal(c.resolveWorkbenchAction(plugins, 'navigate.plugins'), null);
  assert.deepEqual(c.resolveWorkbenchAction(plugins, 'navigate.projects'), {type:'SET_NAV_KEY',key:'projects'});
  assert.deepEqual(c.resolveWorkbenchAction(plugins, 'layout.navigation'), {type:'TOGGLE_NAV'});
});
test('F04-P04 keyboard selection skips disabled commands, wraps and handles no matches', async () => {
  const c = await commands();
  const rows = c.listWorkbenchCommands(projects);
  assert.equal(c.nextCommandId(rows, null, 1), 'navigate.trash');
  assert.equal(c.nextCommandId(rows, 'layout.context-panel', 1), 'navigate.trash');
  assert.equal(c.nextCommandId(rows, 'navigate.trash', -1), 'layout.context-panel');
  assert.equal(c.nextCommandId([], null, 1), null);
  assert.equal(c.nextCommandId(rows.filter(x => !x.enabled), null, 1), null);
});
test('F04-P05 shortcut refuses IME, repeat, handled events, conflicting modifiers and modal scope', async () => {
  const c = await commands();
  assert.equal(c.acceptsPaletteShortcut(chord, false), true);
  assert.equal(c.acceptsPaletteShortcut({...chord, ctrlKey:false, metaKey:true}, false), true);
  for (const patch of [{isComposing:true},{keyCode:229},{repeat:true},{defaultPrevented:true},{altKey:true},{metaKey:true},{shiftKey:false},{key:'s'}]) {
    assert.equal(c.acceptsPaletteShortcut({...chord,...patch}, false), false);
  }
  assert.equal(c.acceptsPaletteShortcut(chord, true), false);
});
test('F04-P06 dispatched allowlisted commands retain actual workspace document and layout objects', async () => {
  const c = await commands();
  let state = INITIAL_STATE;
  const before = state;
  for(const id of ['layout.navigation','layout.project-sidebar','layout.context-panel','navigate.plugins','navigate.projects']){
    const action=c.resolveWorkbenchAction(state,id);
    assert.ok(action);
    state=workspaceReducer(state,action);
  }
  assert.equal(state.navKey,'projects');
  assert.equal(state.navCollapsed,!before.navCollapsed);
  assert.equal(state.treeCollapsed,!before.treeCollapsed);
  assert.equal(state.auxCollapsed,!before.auxCollapsed);
  assert.deepEqual(state.tabs,before.tabs);
  assert.deepEqual(state.layoutTree,before.layoutTree);
  assert.deepEqual(state.viewInstances,before.viewInstances);
  assert.deepEqual(state.viewGroups,before.viewGroups);
});
test('F04-P07 global host and visible entry are wired outside the hidden project workspace', () => {
  const shell=readFileSync(new URL('../../apps/shell/src/layout/ShellLayout.tsx',import.meta.url),'utf8');
  const nav=readFileSync(new URL('../../apps/shell/src/components/GlobalNav.tsx',import.meta.url),'utf8');
  assert.match(shell, /<GlobalNav onOpenCommands=\{openCommands\}/);
  assert.match(shell, /<CommandPalette[\s\S]*?\/\>/);
  assert.ok(shell.lastIndexOf('<CommandPalette') > shell.lastIndexOf('<WorkbenchSectionPage'));
  assert.match(nav,/aria-label="命令面板"/);
  assert.match(nav,/onClick=\{onOpenCommands\}/);
});

test('F04-P08 a blocked modal consumes the palette chord without opening the palette', async () => {
  const c = await commands();
  const consume = (c as unknown as { consumePaletteShortcut?: (
    event: typeof chord & { preventDefault(): void },
    paletteOpen: boolean,
    blocked: boolean,
    open: () => void,
  ) => boolean }).consumePaletteShortcut;
  assert.equal(typeof consume, 'function', 'shortcut handler must expose a testable consume contract');
  const exercise = (paletteOpen: boolean, blocked: boolean) => {
    let prevented = 0;
    let opened = 0;
    const event = { ...chord, preventDefault: () => { prevented += 1; } };
    const handled = consume!(event, paletteOpen, blocked, () => { opened += 1; });
    return { handled, prevented, opened };
  };
  assert.deepEqual(exercise(false, true), { handled: true, prevented: 1, opened: 0 });
  assert.deepEqual(exercise(true, false), { handled: true, prevented: 1, opened: 0 });
  assert.deepEqual(exercise(false, false), { handled: true, prevented: 1, opened: 1 });
  let prevented = 0;
  const nonShortcut = { ...chord, key: 'x', preventDefault: () => { prevented += 1; } };
  assert.equal(consume!(nonShortcut, false, true, () => assert.fail('must not open')), false);
  assert.equal(prevented, 0);
});
test('F04-P09 global key listener consumes the chord before modal admission', () => {
  const hook=readFileSync(new URL('../../apps/shell/src/commands/use-command-palette.ts',import.meta.url),'utf8');
  assert.match(hook,/consumePaletteShortcut\(event,dialog\.open,blocked\(dialog\),openCommands\)/);
});

test('F05-NC01 reserved shortcut does not consume IME, repeats, already-handled or conflicting modifiers', async () => {
  const c=await commands();
  const consume=(c as unknown as {consumePaletteShortcut?: (event: typeof chord & {preventDefault():void}, paletteOpen:boolean, blocked:boolean, open:()=>void)=>boolean}).consumePaletteShortcut;
  assert.equal(typeof consume,'function');
  for(const patch of [{isComposing:true},{keyCode:229},{repeat:true},{defaultPrevented:true},{altKey:true},{metaKey:true},{shiftKey:false},{ctrlKey:false},{key:'s'}]){
    let prevented=0;
    assert.equal(consume!({...chord,...patch,preventDefault:()=>{prevented++;}},false,true,()=>assert.fail('must not open')),false,JSON.stringify(patch));
    assert.equal(prevented,0);
  }
});
