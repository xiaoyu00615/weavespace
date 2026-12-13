import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {createDiagnosticHistory,type DiagnosticHistoryPort} from '../../packages/observability/diagnostic-history-store.ts';
import {encodeDiagnosticSegment,diagnosticSegmentName,decodeDiagnosticSegment} from '../../packages/observability/diagnostic-history-segment.ts';
const now=Date.parse('2026-12-13T12:00:00.000Z'),known=new Set<string>();
function recorder(at=now){
 const r=createDiagnosticRecorder([],{clock:()=>new Date(at)});
 r.logger.info('HOST_READY',{result:'READY',content:'private-canary'});
 return r;
}
function segment(at=now){
 const r=recorder(at),id=randomUUID();
 return {id,bytes:encodeDiagnosticSegment(id,r.runId,r.snapshot(),known)};
}
function fixture(){
 const files=new Map<string,{identity:string;bytes:Buffer}>();
 let next=0,closed=false,publications=0,removals=0;
 const check=()=>{if(closed)throw Error('port closed');};
 const put=(name:string,bytes:Buffer)=>files.set(name,{identity:'1:'+(++next)+':1',bytes:Buffer.from(bytes)});
 const port:DiagnosticHistoryPort={
  list(){check();return [...files.keys()];},
  read(name){check();const x=files.get(name);if(!x)throw Error('missing');return {identity:x.identity,bytes:Buffer.from(x.bytes)};},
  publish(id,bytes){check();publications++;const name=diagnosticSegmentName(id);if(files.has(name))throw Error('collision');put(name,bytes);},
  removeVerified(name,identity,bytes){check();const x=files.get(name);if(!x||x.identity!==identity||!x.bytes.equals(bytes))throw Error('changed');removals++;files.delete(name);},
  close(){closed=true;}
 };
 return {files,port,put,stats:()=>({publications,removals,closed})};
}
test('DIAG03A2-C01 actual controller bounds queue and count, validates published rows',()=>{
 const f=fixture(),r=recorder(),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
 for(let i=0;i<1100;i++)h.append(r.snapshot()[0]);
 const queued=h.health().queued;assert.ok(queued>0&&queued<=1024);assert.equal(h.health().dropped,1100-queued);
 h.flush();assert.equal(h.health().written,queued);assert.equal(h.health().queued,0);
 const name=[...f.files.keys()][0],x=f.files.get(name)!;
 assert.equal(decodeDiagnosticSegment(name.slice(13,-6),x.bytes,known).rows.length,queued);
 assert.equal(x.bytes.toString().includes('private-canary'),false);
 h.close();assert.equal(f.stats().closed,true);
});
test('DIAG03A2-C02 corrupt or unknown inventory blocks all expiry and stage removal',()=>{
 for(const bad of ['corrupt','unknown']){
  const f=fixture(),old=segment(now-8*86400000),stage='diag-stage-'+randomUUID()+'.tmp';
  f.put(diagnosticSegmentName(old.id),old.bytes);f.put(stage,Buffer.from('partial'));
  f.put(bad==='corrupt'?diagnosticSegmentName(randomUUID()):'foreign.txt',Buffer.from('not a segment'));
  const r=recorder(),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
  assert.equal(h.health().state,'degraded');assert.deepEqual(f.stats(),{publications:0,removals:0,closed:true});assert.equal(f.files.size,3);
 }
});
test('DIAG03A2-C03 identity replacement between scan and deletion fails closed',()=>{
 const f=fixture(),old=segment(now-8*86400000),name=diagnosticSegmentName(old.id);f.put(name,old.bytes);
 let reads=0;const original=f.port.read;
 f.port.read=(n)=>{if(n===name&&++reads===2)f.put(name,old.bytes);return original(n);};
 const r=recorder(),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
 assert.equal(h.health().state,'degraded');assert.equal(f.stats().removals,0);assert.deepEqual(f.files.get(name)?.bytes,old.bytes);
});
test('DIAG03A2-C04 publication acknowledged then readback fails; no blind retry or lost business observation',()=>{
 const f=fixture(),r=recorder(),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
 const original=f.port.read;f.port.read=n=>{if(f.stats().publications)throw Error('lost readback');return original(n);};
 const detach=r.attachHistory(h);h.flush();
 assert.equal(h.health().state,'degraded');assert.equal(h.health().written,0);assert.equal(h.health().dropped,1);
 r.logger.info('COMMAND_COMPLETED',{result:'APPLIED',commandType:'document.save'});
 assert.equal(r.snapshot().at(-1)?.result,'APPLIED');h.flush();assert.equal(f.stats().publications,1);assert.equal(f.files.size,1);detach();
});
test('DIAG03A2-C05 unsupported or injected Store does not imply disk capability',async()=>{
 const {createFileProjectStore,createNodeStoreIo}=await import('../../apps/server/src/store/index.ts');
 const {mkdtempSync,rmSync,existsSync}=await import('node:fs');
 const {join}=await import('node:path');const {tmpdir}=await import('node:os');
 const root=mkdtempSync(join(tmpdir(),'ws-diag-port-fixture-'));let store:ReturnType<typeof createFileProjectStore>|undefined;
 try{store=createFileProjectStore({dir:root,io:createNodeStoreIo()});assert.equal(store.openDiagnosticHistory?.(),undefined);assert.equal(existsSync(join(root,'diagnostics-v1')),false);}
 finally{store?.close();rmSync(root,{recursive:true,force:true});}
});

test('DIAG03C2-R1-01 scheduled flush yields, coalesces and retains later arrivals',async()=>{
 const f=fixture(),r=recorder(),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
 for(let i=0;i<5;i++){const a=segment();f.put(diagnosticSegmentName(a.id),a.bytes);}
 h.append(r.snapshot()[0]);let reads=0;const original=f.port.read;
 f.port.read=n=>{reads++;return original(n);};
 const first=h.flushScheduled();assert.equal(first,h.flushScheduled());assert.equal(reads,0);
 h.append(r.snapshot()[0]); // still before scheduled batch capture
 await first;assert.equal(h.health().state,'ready');assert.equal(h.health().written,2);assert.equal(h.health().queued,0);
 // Insert during actual scan, after the current batch has been captured.
 h.append(r.snapshot()[0]);let inserted=false;
 f.port.read=n=>{if(!inserted){inserted=true;setImmediate(()=>h.append(r.snapshot()[0]));}return original(n);};
 await h.flushScheduled();assert.equal(h.health().written,3);assert.equal(h.health().queued,1);
 await h.closeScheduled();assert.equal(h.health().written,4);assert.equal(f.stats().closed,true);
});
test('DIAG03C2-R1-02 complete scan precedes mutation; foreign addition blocks all removal',async()=>{
 const f=fixture(),r=recorder(),old=segment(now-8*86400000),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
 f.put(diagnosticSegmentName(old.id),old.bytes);
 let inserted=false;const original=f.port.read;
 f.port.read=n=>{if(!inserted){inserted=true;setImmediate(()=>f.put('foreign.txt',Buffer.from('keep')));}return original(n);};
 await h.flushScheduled();assert.equal(h.health().state,'degraded');assert.equal(f.stats().removals,0);assert.equal(f.files.size,2);
});
test('DIAG03C2-R1-03 read fault during scan stops scheduled mutation and preserves live events',async()=>{
 const f=fixture(),r=recorder(),a=segment();f.put(diagnosticSegmentName(a.id),a.bytes);
 const h=createDiagnosticHistory(f.port,r.runId,known,()=>now);r.attachHistory(h);
 const task=h.flushScheduled();f.put('unknown.txt',Buffer.from('keep'));
 assert.equal(h.reader.catalog(),null);await task;assert.equal(h.health().state,'degraded');assert.equal(f.stats().publications,0);assert.equal(f.stats().removals,0);
 r.logger.info('HOST_READY',{result:'READY'});assert.equal(r.snapshot().length,2);
});

test('DIAG03C2-R1-04 unknown inventory introduced between removals halts further mutation',async()=>{
 const f=fixture(),r=recorder(),h=createDiagnosticHistory(f.port,r.runId,known,()=>now);
 for(let i=0;i<2;i++){const a=segment(now-8*86400000);f.put(diagnosticSegmentName(a.id),a.bytes);}
 const original=f.port.removeVerified;let injected=false;
 f.port.removeVerified=(n,id,b)=>{original(n,id,b);if(!injected){injected=true;setImmediate(()=>f.put('foreign.txt',Buffer.from('keep')));}};
 await h.flushScheduled();assert.equal(h.health().state,'degraded');assert.equal(f.stats().removals,1);assert.equal(f.stats().publications,0);assert.equal(f.files.size,2);assert.equal(f.files.get('foreign.txt')?.bytes.toString(),'keep');
});
