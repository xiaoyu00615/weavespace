import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../../packages/contracts/diagnostic-event.ts';
import {encodeDiagnosticSegment,decodeDiagnosticSegment,diagnosticSegmentName,planDiagnosticRetention,DIAGNOSTIC_SEGMENT_BYTES,DIAGNOSTIC_SEGMENT_ROWS,DIAGNOSTIC_SEGMENT_COUNT,type DiagnosticSegmentInfo} from '../../packages/observability/diagnostic-history-segment.ts';
const now=Date.parse('2026-12-13T12:00:00.000Z'),known=new Set(['weavespace.markdown']),day=86400000;
function fixture(at=now){
 const r=createDiagnosticRecorder([...known],{clock:()=>new Date(at)});
 r.logger.info('HOST_READY',{result:'READY',path:'private-root-canary'});
 r.logger.info('PLUGIN_ACTIVATED',{status:'ACTIVE',pluginId:'weavespace.markdown',apiKey:'private-key-canary'});
 r.logger.info('COMMAND_COMPLETED',{result:'APPLIED',commandType:'document.save',content:'private-body-canary'});
 return r;
}
function forged(id:string,runId:string,row:string){
 const body=row+'\n',sha256=createHash('sha256').update(body).digest('hex');
 return Buffer.from(JSON.stringify({schemaVersion:1,kind:'diagnostic-history-segment',id,runId,count:1,sha256})+'\n'+body);
}
test('DIAG03A1-01 actual recorder segments round-trip across independent read and disk fixture; redaction preserved',()=>{
 const r=fixture(),id=randomUUID(),dir=mkdtempSync(join(tmpdir(),'ws-diag-segment-'));
 try{
  const bytes=encodeDiagnosticSegment(id,r.runId,r.snapshot(),known);
  const file=join(dir,diagnosticSegmentName(id));
  writeFileSync(file,bytes,{flag:'wx'});
  const result=decodeDiagnosticSegment(id,readFileSync(file),new Set(known));
  assert.deepEqual(result.rows,r.snapshot());
  assert.equal(result.info.records,3);assert.equal(result.info.byteLength,bytes.length);
  assert.equal(result.info.oldestAt,now);assert.equal(result.info.newestAt,now);
  assert.equal(bytes.toString().includes('private-'),false);
  assert.ok(Object.isFrozen(result.rows)&&Object.isFrozen(result.rows[0]));
  const next=fixture(now+1000),nextId=randomUUID();
  assert.notEqual(next.runId,r.runId);
  assert.deepEqual(decodeDiagnosticSegment(nextId,encodeDiagnosticSegment(nextId,next.runId,next.snapshot(),known),known).rows,next.snapshot());
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('DIAG03A1-02 reject torn, oversized, malformed UTF8, wrong identity and recomputed digest with unsafe DTO',()=>{
 const r=fixture(),id=randomUUID(),row=r.snapshot()[0],bytes=encodeDiagnosticSegment(id,r.runId,r.snapshot(),known);
 for(const bad of [bytes.subarray(0,-1),Buffer.concat([bytes,Buffer.from('x')]),Buffer.alloc(DIAGNOSTIC_SEGMENT_BYTES+1),Buffer.from([0xc0,0xaf]),forged(id,r.runId,JSON.stringify({...row,apiKey:'private-canary'})),forged(id,r.runId,JSON.stringify({...row,source:'shell'})),forged(id,r.runId,JSON.stringify({...row,runId:'run-'+randomUUID()})),forged(id,r.runId,JSON.stringify(row).replace('"schemaVersion":1','"schemaVersion":1,"schemaVersion":1')),forged(id,r.runId,JSON.stringify({...row,module:'shell'}))])assert.throws(()=>decodeDiagnosticSegment(id,bad,known),/Invalid diagnostic history segment/);
 assert.throws(()=>decodeDiagnosticSegment(randomUUID(),bytes,known));
 assert.throws(()=>diagnosticSegmentName('../workspace.json'));
 assert.throws(()=>decodeDiagnosticSegment(id,bytes,new Set()));
});
test('DIAG03A1-03 encode does not execute accessor or toJSON; rejects shell, unknown extra and mixed run',()=>{
 const r=fixture(),id=randomUUID(),row=r.snapshot()[0];
 let calls=0;const hostile={...row};Object.defineProperty(hostile,'apiKey',{enumerable:true,get(){calls++;return 'canary';}});
 for(const value of [hostile,{...row,toJSON(){calls++;return row;}},{...row,source:'shell'},{...row,secret:'canary'},{...row,runId:'run-'+randomUUID()}])assert.throws(()=>encodeDiagnosticSegment(id,r.runId,[value as DiagnosticEvent],known));
 assert.equal(calls,0);
 assert.throws(()=>encodeDiagnosticSegment(id,r.runId,[],known));
 assert.throws(()=>encodeDiagnosticSegment(id,r.runId,Array(DIAGNOSTIC_SEGMENT_ROWS+1).fill(row),known));
 // Rows are individually valid but the aggregate still has a hard byte bound.
 const rich={...r.snapshot()[2],traceId:'trace-'+randomUUID(),operationId:'op-'+randomUUID(),errorCode:'ERR_PERMISSION_DENIED' as const,durationMs:12345};
 assert.throws(()=>encodeDiagnosticSegment(id,r.runId,Array(DIAGNOSTIC_SEGMENT_ROWS).fill(rich),known));
});
function info(at:number,byteLength=DIAGNOSTIC_SEGMENT_BYTES):DiagnosticSegmentInfo{
 return {id:randomUUID(),runId:'run-'+randomUUID(),byteLength,records:1,oldestAt:at,newestAt:at};
}
test('DIAG03A1-04 exact retention boundary, whole segment expiry and deterministic capacity eviction',()=>{
 const expired=info(now-7*day-1),edge=info(now-7*day),recent=info(now-1);
 const a=planDiagnosticRetention([recent,edge,expired],null,now);
 assert.deepEqual(a,{status:'ready',remove:[expired.id],bytesAfter:edge.byteLength+recent.byteLength,countAfter:2});
 const full=Array.from({length:DIAGNOSTIC_SEGMENT_COUNT},(_,i)=>info(now-DIAGNOSTIC_SEGMENT_COUNT+i));
 const incoming=info(now);
 const b=planDiagnosticRetention([...full].reverse(),incoming,now);
 assert.deepEqual(b,{status:'ready',remove:[full[0].id],bytesAfter:DIAGNOSTIC_RETENTION.maxTotalBytes,countAfter:DIAGNOSTIC_SEGMENT_COUNT});
 const tiny=full.map(x=>({...x,byteLength:100}));
 const c=planDiagnosticRetention(tiny,{...incoming,byteLength:100},now);
 assert.deepEqual(c,{status:'ready',remove:[tiny[0].id],bytesAfter:14000,countAfter:DIAGNOSTIC_SEGMENT_COUNT});
});
test('DIAG03A1-05 unconfirmed clock, duplicate or foreign inventory cannot authorize deletion',()=>{
 const current=info(now),future=info(now+1);
 for(const [inventory,incoming,clock,reason] of [
  [[future],null,now,'clock'],[[current],future,now,'clock'],[[current,current],null,now,'inventory'],[[current],current,now,'incoming'],[[{...current,id:'../../user'}],null,now,'inventory'],[[],info(now-7*day-1),now,'incoming'],[[],null,NaN,'clock'],
 ] as const)assert.deepEqual(planDiagnosticRetention(inventory,incoming,clock),{status:'blocked',reason});
});
