import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDiagnosticRecorder,observeHostStart,observeHostStop,observeDiagnosticOperation} from '../../packages/observability/index.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createAdapterPluginHost} from '../../apps/server/src/ai-adapter-plugins.ts';
import manifest from '../../plugins/agnes-adapter/manifest.json' with {type:'json'};
test('DIAG02A-01 actual loopback Host listens and closes before corresponding terminal record',async()=>{
 const root=mkdtempSync(join(tmpdir(),'ws-diag-host-')),r=createDiagnosticRecorder([]);
 let server:Awaited<ReturnType<typeof createShellServer>>|undefined;
 try{
  server=await observeHostStart(r.logger,()=>createShellServer({rootDir:root,port:0}));
  assert.deepEqual(r.snapshot().map(x=>x.event),['HOST_STARTING','HOST_READY']);
  assert.match(server.url,/127\.0\.0\.1/);
  await observeHostStop(r.logger,()=>server!.close());server=undefined;
  assert.deepEqual(r.snapshot().map(x=>x.event),['HOST_STARTING','HOST_READY','HOST_STOPPING','HOST_STOPPED']);
  assert.ok(r.snapshot().filter(x=>x.durationMs!==undefined).every(x=>x.durationMs!>=0));assert.ok(!JSON.stringify(r.snapshot()).includes(root));
 }finally{await server?.close();rmSync(root,{recursive:true,force:true});}
});
test('DIAG02A-02 startup or stop failure is not recorded as success and error text does not leak',async()=>{
 const r=createDiagnosticRecorder([]),err=new Error('private-path-canary');
 await assert.rejects(observeHostStart(r.logger,async()=>{throw err}),e=>e===err);
 await assert.rejects(observeHostStop(r.logger,async()=>{throw err}),e=>e===err);
 assert.deepEqual(r.snapshot().map(x=>x.event),['HOST_STARTING','HOST_START_FAILED','HOST_STOPPING','HOST_STOP_FAILED']);assert.ok(!JSON.stringify(r.snapshot()).includes(err.message));
});
test('DIAG02A-03 actual bundled adapter activation, disable, enable and stale/denied terminal result',async()=>{
 const r=createDiagnosticRecorder([manifest.id]),values=new Map<string,boolean>();
 const h=createAdapterPluginHost({read:id=>values.get(id),save:(id,v)=>{values.set(id,v);return true;}},undefined,r.logger);
 await h.ready;
 assert.deepEqual(r.snapshot().map(x=>x.event),['PLUGIN_REGISTERED','PLUGIN_ACTIVATED']);
 assert.equal((await h.setEnabled(manifest.id,false,true,()=>true)).status,'ready');
 assert.equal((await h.setEnabled(manifest.id,true,false,()=>true)).status,'ready');
 assert.equal((await h.setEnabled(manifest.id,false,false,()=>true)).status,'conflict');
 assert.equal((await h.setEnabled(manifest.id,false,true,()=>false)).status,'denied');
 const rows=r.snapshot();assert.deepEqual(rows.filter(x=>x.event==='PLUGIN_CHANGE_RESULT').map(x=>[x.action,x.result]),[['disable','READY'],['enable','READY'],['disable','CONFLICT'],['disable','DENIED']]);
 assert.equal(rows.filter(x=>x.event==='PLUGIN_DEACTIVATED').length,1);assert.equal(rows.filter(x=>x.event==='PLUGIN_ACTIVATED').length,2);
 const deactivated=rows.find(x=>x.event==='PLUGIN_DEACTIVATED')!,change=rows.find(x=>x.event==='PLUGIN_CHANGE_RESULT')!;assert.equal(deactivated.operationId,change.operationId);assert.ok(change.operationId);
});
test('DIAG02A-05 bounded buffer counts evictions, retains no raw content, and snapshots cannot mutate buffer',()=>{
 const r=createDiagnosticRecorder([],{maxRecords:2,maxBytes:4096,clock:()=>new Date('2026-12-13T00:00:00.000Z')});
 for(let i=0;i<5;i++)r.logger.info('HOST_READY',{result:'READY',durationMs:i,secret:'private-canary'});
 r.logger.info('NOT_ADMITTED',{secret:'private-canary'});
 assert.deepEqual(r.snapshot().map(x=>x.durationMs),[3,4]);assert.equal(r.health().dropped,3);assert.equal(r.health().rejected,1);assert.ok(r.health().bytes<=4096);
 assert.ok(Object.isFrozen(r.snapshot())&&Object.isFrozen(r.snapshot()[0]));assert.ok(!JSON.stringify(r.snapshot()).includes('private-canary'));
 const b=createDiagnosticRecorder([],{maxBytes:1});b.logger.info('HOST_READY',{result:'READY'});assert.equal(b.health().dropped,1);assert.equal(b.snapshot().length,0);
});
test('DIAG02A-06 observer sink failure does not change actual operation outcome',async()=>{
 const r=createDiagnosticRecorder([]),logger={...r.logger,log(){throw Error('sink failed');}};
 const value=Object.freeze({status:'ready' as const});
 assert.equal(await observeDiagnosticOperation(logger,'CONFIG_SAVE_RESULT',{action:'provider-save'},async()=>value,()=> 'READY'),value);
 const failure=new Error('operation failed');await assert.rejects(observeDiagnosticOperation(logger,'CONFIG_SAVE_RESULT',{},async()=>{throw failure;},()=> 'READY'),e=>e===failure);
});
