import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {createShellDiagnostics} from '../../apps/shell/src/diagnostics/shell-diagnostics.ts';
import {buildDiagnosticExport,DIAGNOSTIC_EXPORT_MAX_BYTES,type ExportSnapshot} from '../../apps/shell/src/diagnostics/diagnostic-export.ts';
import type {DiagnosticEvent} from '../../packages/contracts/diagnostic-event.ts';
const r=createDiagnosticRecorder([]);r.logger.info('HOST_READY',{result:'READY',path:'C:/private/file',apiKey:'private-canary'});
const row=r.snapshot()[0],known=new Set<string>(),now=new Date('2026-12-13T12:00:00.000Z');
const build=(rows:readonly DiagnosticEvent[],source:ExportSnapshot['source']='live')=>buildDiagnosticExport({source,rows,partial:true},known,now);
test('DIAG04A-01 loaded snapshot only, duplicate order, fixed filename and bounded JSON',()=>{
 const result=build([row,row]);assert.ok(result);
 assert.equal(result.filename,'weavespace-diagnostics-live-2026-12-13T12-00-00-000Z.json');
 assert.deepEqual(JSON.parse(result.json),{schemaVersion:1,kind:'weavespace-diagnostic-snapshot',source:'live',exportedAt:now.toISOString(),scope:'loaded-filtered-rows',partial:true,count:2,records:[row,row]});
 assert.ok(!result.json.includes('private-canary')&&!result.json.includes('C:/private'));
 const max=build(Array(1000).fill(row));assert.ok(max);assert.ok(Buffer.byteLength(max.json)<=DIAGNOSTIC_EXPORT_MAX_BYTES);
 assert.equal(build(Array(1001).fill(row)),null);assert.equal(build([]),null);
});
test('DIAG04A-02 malformed, raw, accessor, toJSON and unknown plugin data rejected atomically',()=>{
 let reads=0;const getter={...row,get apiKey(){reads++;return 'secret';}};
 const bad=[{...row,path:'private'},{...row,token:'secret'},{...row,result:'secret'},{...row,source:'shell'},{...row,pluginId:'untrusted'},getter,{...row,toJSON(){reads++;return 'secret';}},{...row,[Symbol('private')]:'secret'}];
 for(const value of bad)assert.equal(build([row,value as DiagnosticEvent]),null);
 assert.equal(reads,0);
});
test('DIAG04A-03 live run isolation, historical independent runs and Shell allowlist',()=>{
 const other=createDiagnosticRecorder([]);other.logger.info('HOST_READY',{result:'READY'});
 assert.equal(build([row,other.snapshot()[0]]),null);
 assert.ok(build([row,other.snapshot()[0]],'history'));
 const shell=createShellDiagnostics(['weavespace.fixture']);shell.markReady();shell.recordNavigation('diagnostics');
 const rows=shell.snapshot();assert.equal(rows.length,2);
 assert.equal(build(rows,'history'),null);assert.equal(build([row],'shell'),null);
 const file=buildDiagnosticExport({source:'shell',rows,partial:true},shell.exportPluginIds(),now);assert.ok(file);assert.equal(JSON.parse(file.json).source,'shell');
 const plugin={...rows[0],event:'PLUGIN_ACTIVATED',module:'plugin',result:'ACTIVE',pluginId:'weavespace.fixture'} as DiagnosticEvent;
 assert.equal(build([plugin],'shell'),null);
 assert.ok(buildDiagnosticExport({source:'shell',rows:[plugin],partial:true},shell.exportPluginIds(),now));
});
