import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,readdirSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createShellDiagnostics} from '../../apps/shell/src/diagnostics/shell-diagnostics.ts';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {inspectDiagnosticPersistenceRoot,DIAGNOSTIC_DIRECTORY} from '../../apps/server/src/diagnostic-persistence-preflight.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';
import manifest from '../../plugins/profile/manifest.json' with {type:'json'};
test('DIAG02B2-01 real Shell runtime transitions, local toggle outcomes and navigation de-duplication',async()=>{
 const d=createShellDiagnostics([manifest.id]),host=createDiagnosticRecorder([manifest.id]),runtime=createPluginRuntime();
 runtime.subscribeLifecycle(d.captureLifecycle);
 assert.equal(runtime.register(manifest as PluginManifest,{activate(){},deactivate(){}}).ok,true);
 assert.equal((await runtime.activate(manifest.id))?.status,'ACTIVE');
 d.markReady();d.markReady();
 d.recordNavigation('projects');d.recordNavigation('projects');d.recordNavigation('diagnostics');d.recordNavigation('plugin:private-canary:page');
 const value=await d.observeToggle(manifest.id,false,()=>runtime.deactivate(manifest.id));assert.equal(value.ok,true);
 const rows=d.snapshot();
 assert.deepEqual(rows.map(x=>x.event),['PLUGIN_REGISTERED','PLUGIN_ACTIVATED','SHELL_READY','NAVIGATION_CHANGED','NAVIGATION_CHANGED','NAVIGATION_CHANGED','PLUGIN_DEACTIVATED','PLUGIN_CHANGE_RESULT']);
 assert.deepEqual(rows.filter(x=>x.event==='NAVIGATION_CHANGED').map(x=>x.destination),['projects','diagnostics','extension']);
 assert.ok(rows.every(x=>x.source==='shell'&&x.runId!==host.runId));assert.equal(host.snapshot().length,0);assert.equal(JSON.stringify(rows).includes('private-canary'),false);
});
test('DIAG02B2-02 read-only persistence preflight refuses aliases, files, missing roots and unknown existing ownership',()=>{
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-diag-preflight-')),root=join(base,'store'),outside=join(base,'outside');
 try{
  mkdirSync(root);mkdirSync(outside);
  const target=join(root,DIAGNOSTIC_DIRECTORY);
  assert.equal(inspectDiagnosticPersistenceRoot(root),'empty-target');assert.deepEqual(readdirSync(root),[]);
  mkdirSync(target);assert.equal(inspectDiagnosticPersistenceRoot(root),'requires-owner-verification');rmSync(target,{recursive:true});
  writeFileSync(target,'private-canary');assert.equal(inspectDiagnosticPersistenceRoot(root),'blocked');rmSync(target);
  symlinkSync(outside,target,process.platform==='win32'?'junction':'dir');assert.equal(inspectDiagnosticPersistenceRoot(root),'blocked');rmSync(target,{recursive:true});
  symlinkSync(root,join(base,'alias'),process.platform==='win32'?'junction':'dir');assert.equal(inspectDiagnosticPersistenceRoot(join(base,'alias')),'blocked');
  assert.equal(inspectDiagnosticPersistenceRoot(join(base,'missing')),'blocked');assert.deepEqual(readdirSync(outside),[]);
 }finally{rmSync(base,{recursive:true,force:true});}
});
