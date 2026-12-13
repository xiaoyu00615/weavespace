/** Near-capacity real Windows evidence. Synthetic canonical rows are a load
 * fixture only; actual Store, native port, controller and HTTP are not mocked.
 * Predeclared interactive budget; a miss is RED, not a tuned-away threshold.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {mkdtempSync,realpathSync,rmSync,readdirSync,statSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFileProjectStore} from '../../apps/server/src/store/index.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createDiagnosticRecorder,observeHostStart,observeHostStop} from '../../packages/observability/index.ts';
import {createDiagnosticHistory} from '../../packages/observability/diagnostic-history-store.ts';
import {encodeDiagnosticSegment,diagnosticSegmentName,DIAGNOSTIC_SEGMENT_BYTES} from '../../packages/observability/diagnostic-history-segment.ts';
const MiB=1024*1024,known=new Set(),budget={maintenanceCompletionMs:8000,startupMs:8000,pageP95Ms:250,pageMaxMs:1000,idleFlushMs:100,busyFlushMs:150,loopDelayMs:150,healthMaxMs:500,closeMs:8000};
const round=x=>Math.round(x*100)/100;
const stats=values=>{const a=values.slice().sort((x,y)=>x-y);return {count:a.length,min:round(a[0]),p50:round(a[Math.ceil(a.length*.5)-1]),p95:round(a[Math.ceil(a.length*.95)-1]),max:round(a.at(-1))};};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function timed(fn){const start=performance.now(),value=await fn();return {ms:round(performance.now()-start),value};}
async function blockMeasure(fn){
 const start=performance.now();
 const pulse=new Promise(resolve=>setTimeout(()=>resolve(round(performance.now()-start)),0));
 const op=performance.now();fn();const ms=round(performance.now()-op);
 return {ms,loopDelayMs:await pulse};
}
async function scheduledMeasure(history){
 const began=performance.now(),drift=[];let expected=began+10;
 const timer=setInterval(()=>{const now=performance.now();drift.push(Math.max(0,now-expected));expected=now+10;},10);
 try{
  const start=performance.now(),task=history.flushScheduled(),launchMs=round(performance.now()-start);
  await task;const completionMs=round(performance.now()-began);
  // Capture the final slice if it delayed the interval.
  await delay(25);
  return {ms:launchMs,completionMs,loopDelayMs:round(Math.max(0,...drift))};
 }finally{clearInterval(timer);}
}
function rowAt(rec,at){
 const r=createDiagnosticRecorder([],{clock:()=>new Date(at)});
 r.logger.info('AI_REQUEST_RESULT',{result:'COMPLETED',action:'send-text',traceId:'trace-'+randomUUID(),operationId:'op-'+randomUUID(),durationMs:123.456});
 const row=r.snapshot()[0];assert.ok(row);return Object.freeze({...row,runId:rec.runId});
}
function diskBytes(dir){return readdirSync(dir).reduce((n,name)=>n+statSync(join(dir,name)).size,0);}
test('DIAG03C2-R1-P01 near-capacity real native history recovery, flush, HTTP paging and event-loop delay',{timeout:180000},async()=>{
 assert.equal(process.platform,'win32');
 assert.ok(process.env.GITHUB_SHA&&process.env.WS_DIAG_PERF_EVIDENCE,'isolated CI fixture required');
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-diag-perf-')),dir=join(root,'diagnostics-v1');
 let store,host,history,hostRec;
 const evidence={sha:process.env.GITHUB_SHA,budget,scope:'actual Windows native disk/controller/managed Host; synthetic canonical load; warm CI disk cache',samples:{}};
 try{
  store=createFileProjectStore({dir:root});let port=store.openDiagnosticHistory();assert.ok(port);
  const rec=createDiagnosticRecorder([]),now=Date.now(),seed=[];
  for(let i=0;i<139;i++){
   const row=rowAt(rec,now-100000+i),id=randomUUID();
   const n=Math.min(1024,Math.floor((DIAGNOSTIC_SEGMENT_BYTES-512)/(Buffer.byteLength(JSON.stringify(row))+1)));
   const bytes=encodeDiagnosticSegment(id,rec.runId,Array(n).fill(row),known);
   assert.ok(bytes.length>=240*1024&&bytes.length<=DIAGNOSTIC_SEGMENT_BYTES);
   port.publish(id,bytes);seed.push({id,records:n,bytes:bytes.length});
  }
  const initialBytes=diskBytes(dir);assert.ok(initialBytes>=32*MiB&&initialBytes<=35*MiB);
  evidence.inventory={segments:139,bytes:initialBytes,records:seed.reduce((n,s)=>n+s.records,0)};
  store.close();store=undefined;
  // Controller-only timings isolate synchronous disk work from HTTP/network.
  store=createFileProjectStore({dir:root});port=store.openDiagnosticHistory();assert.ok(port);
  const current=createDiagnosticRecorder([]);
  evidence.samples.controllerRecovery=await blockMeasure(()=>{history=createDiagnosticHistory(port,current.runId,known);});
  assert.equal(history.health().state,'ready');assert.equal(history.health().segments,139);
  const idle=[],busy=[],append=[];
  for(let i=0;i<3;i++)idle.push(await scheduledMeasure(history));
  for(let i=0;i<3;i++){
   const row=rowAt(current,Date.now());
   append.push(await blockMeasure(()=>{for(let j=0;j<500;j++)history.append(row);}));
   assert.equal(history.health().queued,500);
   busy.push(await scheduledMeasure(history));
   assert.equal(history.health().state,'ready');assert.equal(history.health().queued,0);assert.equal(history.health().segments,139);
   assert.ok(diskBytes(dir)<=35*MiB);
  }
  evidence.metricDefinitions={idleFlushMs:'scheduled dispatch synchronous time, not total completion',busyFlushMs:'scheduled dispatch synchronous time, not total completion',loopDelayMs:'10ms interval drift during scheduled maintenance and 25ms production timer drift',maintenanceCompletionMs:'entire asynchronous inventory verification and publication'};
  evidence.samples.idleFlush=idle;evidence.samples.append500=append;evidence.samples.busyFlush=busy;
  evidence.samples.controllerClose=await blockMeasure(()=>history.close());history=undefined;store.close();store=undefined;
  // Actual managed Host: startup recovery and HTTP through existing token gate.
  hostRec=createDiagnosticRecorder([]);
  const start=await timed(()=>observeHostStart(hostRec.logger,()=>createShellServer({managedStore:{dir:root},port:0,diagnosticLogger:hostRec.logger,diagnosticRecorder:hostRec})));
  host=start.value;evidence.samples.hostStartupMs=start.ms;
  const t=(await(await fetch(host.url+'/api/session-token')).json()).token;
  const h=await(await fetch(host.url+'/api/health')).json();assert.equal(h.workspaceMode,'multi');
  const headers={'content-type':'application/json','x-ws-token':t,origin:host.url};
  const query={source:'history',workspaceKey:h.workspaceKey??null,limit:200};
  const queryPage=async(q)=>{
   const r=await fetch(host.url+'/api/diagnostics/read',{method:'POST',headers,body:JSON.stringify(q),signal:AbortSignal.timeout(8000)});
   assert.equal(r.status,200);const b=await r.json();assert.equal(b.status,'ready');assert.ok(b.rows.length<=200);return b;
  };
  const pages=[],emptyPages=[];let cursor=null;
  for(let i=0;i<12;i++){const a=await timed(()=>queryPage({...query,...(cursor?{cursor}:{})}));pages.push(a.ms);assert.equal(a.value.rows.length,200);assert.ok(a.value.hasMore);cursor=a.value.cursor;}
  // Worst-case filter examines four full segments without matches per page.
  cursor=null;for(let i=0;i<12;i++){const a=await timed(()=>queryPage({...query,event:'HOST_START_FAILED',...(cursor?{cursor}:{})}));emptyPages.push(a.ms);assert.equal(a.value.rows.length,0);assert.ok(a.value.hasMore);cursor=a.value.cursor;}
  evidence.samples.historyPages=stats(pages);evidence.samples.emptyFilterPages=stats(emptyPages);
  // Measure production 30-second timer, not a test-only shorter cadence.
  // Track event-loop drift and actual health RTT while a real flush occurs.
  const beforeNames=new Set(readdirSync(dir)),health=[],drift=[];const began=performance.now();
  let expected=performance.now()+25;
  const pulse=setInterval(()=>{const now=performance.now();drift.push(Math.max(0,now-expected));expected=now+25;},25);
  try{
   let persisted=false;
   while(performance.now()-began<40000){
    const a=await timed(async()=>{const r=await fetch(host.url+'/api/health',{signal:AbortSignal.timeout(8000)});assert.equal(r.status,200);return r.json();});
    health.push(a.ms);assert.equal(a.value.status,'APPLIED');
    if(readdirSync(dir).some(name=>!beforeNames.has(name)&&name.startsWith('diag-segment-'))){persisted=true;break;}
    await delay(100);
   }
   assert.ok(persisted,'production timer must publish new segment');
  }finally{clearInterval(pulse);}
  evidence.samples.timerHealth=stats(health);evidence.samples.timerDrift=stats(drift);
  const closing=await timed(()=>observeHostStop(hostRec.logger,()=>host.close()));host=undefined;evidence.samples.hostCloseMs=closing.ms;
  assert.equal(existsSync(join(root,'workspace.lock')),false);assert.ok(diskBytes(dir)<=35*MiB);
  const worst=a=>Math.max(...a.map(x=>x.ms));
  const loop=Math.max(...idle.map(x=>x.loopDelayMs),...busy.map(x=>x.loopDelayMs),evidence.samples.timerDrift.max);
  evidence.violations=[
   ['startupMs',start.ms,budget.startupMs],
   ['pageP95Ms',Math.max(evidence.samples.historyPages.p95,evidence.samples.emptyFilterPages.p95),budget.pageP95Ms],
   ['pageMaxMs',Math.max(evidence.samples.historyPages.max,evidence.samples.emptyFilterPages.max),budget.pageMaxMs],
   ['idleFlushMs',worst(idle),budget.idleFlushMs],['busyFlushMs',worst(busy),budget.busyFlushMs],
   ['maintenanceCompletionMs',Math.max(...idle.map(x=>x.completionMs),...busy.map(x=>x.completionMs)),budget.maintenanceCompletionMs],['loopDelayMs',loop,budget.loopDelayMs],['healthMaxMs',evidence.samples.timerHealth.max,budget.healthMaxMs],
   ['closeMs',closing.ms,budget.closeMs]
  ].filter(([,actual,max])=>actual>max).map(([name,actual,max])=>({name,actual,max}));
  console.log('DIAG03C2-R1-PERF '+JSON.stringify(evidence));
  assert.deepEqual(evidence.violations,[],'interactive performance budget exceeded; preserve original measurement');
 }finally{
  writeFileSync(process.env.WS_DIAG_PERF_EVIDENCE,JSON.stringify(evidence,null,2));
  history?.close();await host?.close();store?.close();rmSync(root,{recursive:true,force:true});
 }
});
