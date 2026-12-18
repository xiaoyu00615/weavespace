import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {WORKBENCH_PANEL_IDENTITIES} from '../../../../packages/contracts/project-workbench-regions.ts';
import {createPluginPreferenceStore,isPersistablePluginId,shouldActivatePlugin,PLUGIN_PREFERENCES_STORAGE_KEY,EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY} from '../../../../apps/shell/src/preferences/workbench-preferences.ts';
import {TERMINAL_EXECUTION_DEFAULT} from '../../../../packages/contracts/terminal.ts';

const id=WORKBENCH_PANEL_IDENTITIES.terminal.pluginId;
const source=path=>readFileSync(new URL('../../../../'+path,import.meta.url),'utf8');
const registry=source('apps/shell/src/capabilities/registry.ts');
function storage(){
  const values=new Map();
  let broken=false;
  return {values,getItem:key=>values.get(key)??null,
    setItem(key,value){if(broken)throw Error('storage unavailable');values.set(key,value)},
    fail(){broken=true}};
}
test('T02BA-P01 existing preferences and DSH policy stay unchanged',()=>{
  const s=storage(),p=createPluginPreferenceStore(s);
  assert.equal(p.set('weavespace.dock-status',false),true);
  assert.equal(p.set('weavespace.profile',false),true);
  assert.equal(p.set('weavespace.dsh-ai',true),false);
  const restored=createPluginPreferenceStore(s);
  assert.equal(restored.get('weavespace.dock-status'),false);
  assert.equal(restored.get('weavespace.profile'),false);
  assert.equal(shouldActivatePlugin('weavespace.dsh-ai',true,restored),false);
});
test('T02BA-P02 terminal has no production execution admission',()=>{
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
  const manifest=JSON.parse(source('plugins/terminal/manifest.json'));
  assert.deepEqual(manifest.requestedPermissions,[]);
  assert.equal(manifest.entrypoints.host,undefined);
  const client=source('plugins/terminal/client.ts');
  assert.doesNotMatch(client,/fetch\s*\(|node:child_process|node-pty|WebSocket|localStorage/);
  for(const path of ['plugins/terminal/dock-view.tsx','plugins/terminal/panels/terminal-dock-panel.tsx']){
    assert.doesNotMatch(source(path),/fetch\s*\(|node:child_process|node-pty|WebSocket|localStorage/);
  }

});
test('T02BA-R01 actual registry imports and registers terminal exactly once, default off before extras',()=>{
  assert.match(registry,/import terminalManifest from ['"][^'"]*plugins\/terminal\/manifest\.json['"]/);
  assert.match(registry,/import \{\s*createTerminalDockViewModule\s*\} from ['"][^'"]*plugins\/terminal\/dock-view\.tsx['"]/);
  const rows=[...registry.matchAll(/\{\s*manifest:\s*terminalManifest as PluginManifest,\s*module:\s*createTerminalDockViewModule\(\),\s*activate:\s*false\s*\}/g)];
  assert.equal(rows.length,1,'expected exactly one trusted default-off registration');
  assert.ok(rows[0].index<registry.indexOf('...(options.extraPlugins ?? []).map'));
  assert.match(registry,/const diagnostics=createShellDiagnostics\(\[\.\.\.BUILTIN_PLUGINS\.map/);
  assert.ok(rows[0].index>registry.indexOf('const BUILTIN_PLUGINS:')&&rows[0].index<registry.indexOf('export interface ShellCapabilityRegistryOptions'),'reuse built-in inventory and diagnostic ownership');
});
test('T02BA-R02 terminal UI preference round trips independently from legacy keys',()=>{
  const s=storage(),p=createPluginPreferenceStore(s);
  assert.equal(isPersistablePluginId(id),true);
  assert.equal(p.get(id),undefined);
  assert.equal(shouldActivatePlugin(id,false,p),false);
  assert.equal(p.set('weavespace.dock-status',false),true);
  assert.equal(p.set('weavespace.profile',false),true);
  const legacy=s.getItem(PLUGIN_PREFERENCES_STORAGE_KEY);
  assert.equal(p.set(id,true),true);
  assert.equal(s.getItem(PLUGIN_PREFERENCES_STORAGE_KEY),legacy);
  const ext=JSON.parse(s.getItem(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY));
  assert.deepEqual(ext,{version:1,overrides:{'weavespace.profile':false,[id]:true}});
  const restored=createPluginPreferenceStore(s);
  assert.equal(shouldActivatePlugin(id,false,restored),true);
  assert.equal(restored.get('weavespace.profile'),false);
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false,'UI preference is not execution authority');
});
test('T02BA-R03 explicit off and reset are durable, failed writes preserve prior state',()=>{
  const s=storage(),p=createPluginPreferenceStore(s);
  assert.equal(p.set(id,true),true);
  assert.equal(p.set(id,false),true);
  assert.equal(createPluginPreferenceStore(s).get(id),false);
  assert.equal(p.set(id,undefined),true);
  const restored=createPluginPreferenceStore(s);
  assert.equal(restored.get(id),undefined);
  assert.equal(shouldActivatePlugin(id,false,restored),false);
  s.fail();
  const prior=s.getItem(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY);
  assert.equal(restored.set(id,true),false);
  assert.equal(restored.get(id),undefined);
  assert.equal(s.getItem(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY),prior);
});
test('T02BA-R04 valid terminal override restores; invalid/foreign payloads never grant a preference',()=>{
  const s=storage();
  s.values.set(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY,JSON.stringify({version:1,overrides:{[id]:true}}));
  assert.equal(createPluginPreferenceStore(s).get(id),true);
  for(const overrides of [{[id]:'true'},{[id]:true,'weavespace.dsh-ai':true},{[id]:true,'unknown.plugin':true}]){
    s.values.set(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY,JSON.stringify({version:1,overrides}));
    assert.equal(createPluginPreferenceStore(s).get(id),undefined);
  }
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});
