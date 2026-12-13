import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {projectDiagnosticEvent} from '../../packages/observability/diagnostic-projection.ts';
import {DIAGNOSTIC_RETENTION} from '../../packages/contracts/diagnostic-event.ts';
import {createLogger,createMemorySink,newTraceId,newOperationId,runWithTrace,runWithOperation} from '../../packages/observability/index.ts';
const scope={runId:'run-'+randomUUID(),knownPluginIds:new Set(['weavespace.markdown'])};
const raw=(extra:Record<string,unknown>={})=>({timestamp:'2026-12-13T12:00:00.000Z',level:'INFO',module:'anything',event:'COMMAND_COMPLETED',runId:scope.runId,result:'APPLIED',commandType:'document.save',...extra});
test('DIAG01-01 real logger trace and operation survive projection, raw identity and path do not',()=>{
 const sink=createMemorySink(),logger=createLogger({module:'document.save',runId:scope.runId,sinks:[sink]});
 const traceId=newTraceId(),operationId=newOperationId();
 runWithTrace({runId:scope.runId,traceId},()=>runWithOperation(operationId,()=>logger.info('COMMAND_COMPLETED',{commandType:'document.save',result:'APPLIED',resourceId:'secret-file',actorId:'private-user',resourcePath:'C:/private/file.md',durationMs:12})));
 const row=projectDiagnosticEvent(sink.records[0],scope)!;
 assert.deepEqual(row,{schemaVersion:1,timestamp:sink.records[0].timestamp,level:'INFO',module:'command',event:'COMMAND_COMPLETED',runId:scope.runId,traceId,operationId,result:'APPLIED',durationMs:12,commandType:'document.save'});
 assert.ok(Object.isFrozen(row));
});
test('DIAG01-02 deny arbitrary fields, secret-bearing nested values, paths and raw messages',()=>{
 const secret='CANARY-private-credential-875';
 const row=projectDiagnosticEvent(raw({module:secret,traceId:secret,operationId:secret,actorId:secret,resourceId:secret,apiKey:secret,Authorization:secret,cookie:secret,body:secret,prompt:secret,content:secret,path:'C:/'+secret,stack:secret,message:secret,errorCode:secret,extra:{nested:[secret]},commandType:secret,pluginId:secret}),scope)!;
 assert.ok(row);assert.equal(JSON.stringify(row).includes(secret),false);
 assert.deepEqual(Object.keys(row).sort(),['schemaVersion','timestamp','level','module','event','runId','result'].sort());
 assert.ok(Buffer.byteLength(JSON.stringify(row))<DIAGNOSTIC_RETENTION.maxRecordBytes);
});
test('DIAG01-03 reject unknown event, foreign run, malformed time, invalid level and contradictory result',()=>{
 for(const x of [raw({event:'API_KEY_CANARY'}),raw({runId:'run-'+randomUUID()}),raw({timestamp:'2026-02-30T00:00:00.000Z'}),raw({timestamp:'2026-12-13T12:00:00+08:00'}),raw({level:'FATAL'}),raw({event:'COMMAND_REJECTED',result:'APPLIED'}),raw({result:'private value'}),raw({event:'CONFIG_SAVE_RESULT',result:undefined}),null,[],Object.create(raw())])assert.equal(projectDiagnosticEvent(x,scope),null);
});
test('DIAG01-04 actual plugin vocabulary, trusted ID only, no guessed success',()=>{
 const row=projectDiagnosticEvent(raw({event:'PLUGIN_ACTIVATED',status:'ACTIVE',pluginId:'weavespace.markdown',pluginVersion:'secret-version',durationMs:8}),scope)!;
 assert.equal(row.module,'plugin');assert.equal(row.result,'ACTIVE');assert.equal(row.pluginId,'weavespace.markdown');assert.equal(Object.hasOwn(row,'pluginVersion'),false);
 assert.equal(projectDiagnosticEvent(raw({event:'PLUGIN_ACTIVATED',status:'FAILED'}),scope),null);
 const unknown=projectDiagnosticEvent(raw({event:'PLUGIN_ACTIVATED',status:'ACTIVE',pluginId:'private.secret'}),scope)!;assert.equal(Object.hasOwn(unknown,'pluginId'),false);
});
test('DIAG01-05 no getters, no toJSON execution, no arbitrary error codes',()=>{
 let calls=0;const x=raw({errorCode:'ERR_PERMISSION_DENIED',durationMs:Infinity,toJSON(){calls++;throw Error('secret');}});
 Object.defineProperty(x,'prompt',{enumerable:true,get(){calls++;throw Error('secret');}});
 Object.defineProperty(x,'traceId',{enumerable:true,get(){calls++;throw Error('secret');}});
 const row=projectDiagnosticEvent(x,scope)!;assert.equal(row.errorCode,'ERR_PERMISSION_DENIED');assert.equal(Object.hasOwn(row,'durationMs'),false);assert.equal(Object.hasOwn(row,'traceId'),false);assert.equal(calls,0);
 const bad=raw();Object.defineProperty(bad,'event',{enumerable:true,get(){calls++;return 'COMMAND_COMPLETED';}});assert.equal(projectDiagnosticEvent(bad,scope),null);assert.equal(calls,0);
});
test('DIAG01-06 unknown command outcome remains unknown; dedup never claims a new mutation',()=>{
 const u=projectDiagnosticEvent(raw({result:'UNKNOWN',errorCode:'ERR_OUTCOME_UNKNOWN'}),scope)!;assert.equal(u.result,'UNKNOWN');assert.equal(u.errorCode,'ERR_OUTCOME_UNKNOWN');
 const d=projectDiagnosticEvent(raw({event:'COMMAND_DEDUPLICATED'}),scope)!;assert.equal(d.event,'COMMAND_DEDUPLICATED');
 const n=projectDiagnosticEvent(raw({event:'NAVIGATION_CHANGED',destination:'diagnostics',result:undefined}),scope)!;assert.equal(n.destination,'diagnostics');assert.equal(n.result,undefined);
 assert.equal(DIAGNOSTIC_RETENTION.maxPageSize,200);assert.equal(DIAGNOSTIC_RETENTION.maxTotalBytes,35*1024*1024);
});
