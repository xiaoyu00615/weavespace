import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,readFileSync,writeFileSync,readdirSync,existsSync,linkSync,symlinkSync,renameSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createFileProjectStore} from '../../apps/server/src/store/index.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {createDiagnosticHistory} from '../../packages/observability/diagnostic-history-store.ts';
import {decodeDiagnosticSegment,encodeDiagnosticSegment,diagnosticSegmentName} from '../../packages/observability/diagnostic-history-segment.ts';
const native=createRequire(import.meta.url)(resolve('packages/observability/native/windows/build/Release/diagnostic_history_native.node'));
const base=()=>mkdtempSync(join(realpathSync.native(tmpdir()),'ws-diag-native-'));
const known=new Set();
function segment(at=Date.now()){
 const r=createDiagnosticRecorder([],{clock:()=>new Date(at)}),id=randomUUID();
 r.logger.info('HOST_READY',{result:'READY',content:'private-canary'});
 return {id,bytes:encodeDiagnosticSegment(id,r.runId,r.snapshot(),known),r};
}
test('DIAG03A2-N01 actual Store lock, private native publication, no replace, reopen and exact deletion',()=>{
 const root=base();let store,port;
 try{
  store=createFileProjectStore({dir:root});
  assert.throws(()=>native.openHistory(root,'wrong-receipt'));
  assert.equal(existsSync(join(root,'diagnostics-v1')),false);
  port=store.openDiagnosticHistory();assert.ok(port);
  assert.throws(()=>rmSync(join(root,'workspace.lock')));
  const a=segment();port.publish(a.id,a.bytes);
  const name=diagnosticSegmentName(a.id),x=port.read(name);assert.deepEqual(x.bytes,a.bytes);
  assert.throws(()=>port.removeVerified(name,'0:0:0',x.bytes));
  assert.throws(()=>port.removeVerified(name,x.identity,Buffer.from('wrong')));
  assert.throws(()=>port.read('../workspace.json'));
  assert.throws(()=>port.publish(a.id,a.bytes));
  store.close();store=undefined;
  assert.throws(()=>port.list());assert.equal(existsSync(join(root,'workspace.lock')),false);
  store=createFileProjectStore({dir:root});port=store.openDiagnosticHistory();assert.ok(port);
  // Failed no-replace left one owned stage; controller recovers it.
  const history=createDiagnosticHistory(port,'run-'+randomUUID(),known);
  assert.equal(history.health().state,'ready');assert.deepEqual(port.list(),[name]);
  const y=port.read(name);assert.equal(y.identity,x.identity);assert.deepEqual(y.bytes,a.bytes);
  port.removeVerified(name,y.identity,y.bytes);assert.deepEqual(port.list(),[]);
  history.close();
 }finally{store?.close();rmSync(root,{recursive:true,force:true});}
});
test('DIAG03A2-N02 actual managed Host close flush, restart, seven-day deletion, independent run and privacy',async()=>{
 const root=base();let server,store;
 try{
  store=createFileProjectStore({dir:root});const p=store.openDiagnosticHistory();assert.ok(p);
  const old=segment(Date.now()-8*86400000);p.publish(old.id,old.bytes);store.close();store=undefined;
  const r=createDiagnosticRecorder([]);
  r.logger.info('HOST_STARTING',{result:'STARTING',path:root});
  server=await createShellServer({managedStore:{dir:root},port:0,diagnosticLogger:r.logger,diagnosticRecorder:r});
  r.logger.info('HOST_READY',{result:'READY',content:'private-canary'});
  assert.equal((await fetch(server.url+'/api/session-token')).status,200);
  await server.close();server=undefined;
  store=createFileProjectStore({dir:root});const next=store.openDiagnosticHistory();assert.ok(next);
  assert.equal(next.list().length,1);assert.ok(!next.list().includes(diagnosticSegmentName(old.id)));
  const name=next.list()[0],id=name.slice(13,-6),x=next.read(name);
  const rows=decodeDiagnosticSegment(id,x.bytes,known).rows;
  assert.deepEqual(rows.map(x=>x.event),['HOST_STARTING','HOST_READY']);
  assert.ok(rows.every(x=>x.runId===r.runId));assert.equal(x.bytes.toString().includes('private-canary'),false);assert.equal(x.bytes.toString().includes(root),false);
 }finally{await server?.close();store?.close();rmSync(root,{recursive:true,force:true});}
});
test('DIAG03A2-N03 foreign directory, junction, owner marker mismatch and hardlink fail closed',()=>{
 const root=base(),outside=base();let store;
 try{
  const dir=join(root,'diagnostics-v1');
  mkdirSync(dir);writeFileSync(join(dir,'sentinel'),'foreign');
  store=createFileProjectStore({dir:root});assert.equal(store.openDiagnosticHistory(),undefined);store.close();store=undefined;
  assert.equal(readFileSync(join(dir,'sentinel'),'utf8'),'foreign');rmSync(dir,{recursive:true});
  symlinkSync(outside,dir,'junction');
  store=createFileProjectStore({dir:root});assert.equal(store.openDiagnosticHistory(),undefined);store.close();store=undefined;
  rmSync(dir,{recursive:true});assert.deepEqual(readdirSync(outside),[]);
  store=createFileProjectStore({dir:root});const p=store.openDiagnosticHistory();assert.ok(p);
  const a=segment();p.publish(a.id,a.bytes);const name=diagnosticSegmentName(a.id);
  store.close();store=undefined;
  linkSync(join(dir,name),join(outside,'hardlink'));
  store=createFileProjectStore({dir:root});const q=store.openDiagnosticHistory();assert.ok(q);
  assert.throws(()=>q.read(name));
  const history=createDiagnosticHistory(q,'run-'+randomUUID(),known);assert.equal(history.health().state,'degraded');
  assert.deepEqual(readFileSync(join(outside,'hardlink')),a.bytes);
  store.close();store=undefined;rmSync(join(outside,'hardlink'));
  writeFileSync(join(dir,'owner-v1'),'wrong-owner');
  store=createFileProjectStore({dir:root});assert.equal(store.openDiagnosticHistory(),undefined);
  assert.deepEqual(readFileSync(join(dir,name)),a.bytes);
 }finally{store?.close();rmSync(root,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
test('DIAG03A2-N04 invalid ownership leaves Host usable and no foreign mutation',async()=>{
 const root=base();let server;
 try{
  mkdirSync(join(root,'diagnostics-v1'));writeFileSync(join(root,'diagnostics-v1','sentinel'),'foreign');
  const r=createDiagnosticRecorder([]);
  server=await createShellServer({managedStore:{dir:root},port:0,diagnosticLogger:r.logger,diagnosticRecorder:r});
  r.logger.info('HOST_READY',{result:'READY'});
  assert.equal((await fetch(server.url+'/api/session-token')).status,200);
  assert.equal(r.snapshot().at(-1).event,'HOST_READY');
  await server.close();server=undefined;
  assert.equal(readFileSync(join(root,'diagnostics-v1','sentinel'),'utf8'),'foreign');
  assert.equal(existsSync(join(root,'workspace.lock')),false);
 }finally{await server?.close();rmSync(root,{recursive:true,force:true});}
});

test('DIAG03A2-N05 actual native capacity rotation at 139 segments, preserves remaining identities',{timeout:120000},()=>{
 const root=base();let store;
 try{
  store=createFileProjectStore({dir:root});const p=store.openDiagnosticHistory();assert.ok(p);
  const now=Date.now(),seed=[];
  for(let i=0;i<139;i++){
   const s=segment(now-10000+i);p.publish(s.id,s.bytes);
   const name=diagnosticSegmentName(s.id);seed.push({name,...p.read(name)});
  }
  const current=segment(now),h=createDiagnosticHistory(p,current.r.runId,known,()=>now);
  assert.equal(h.health().segments,139);
  h.append(current.r.snapshot()[0]);h.flush();
  assert.equal(h.health().state,'ready');assert.equal(h.health().written,1);assert.equal(h.health().segments,139);
  const names=p.list();assert.equal(names.length,139);assert.ok(!names.includes(seed[0].name));
  for(const s of seed.slice(1)){assert.ok(names.includes(s.name));const x=p.read(s.name);assert.equal(x.identity,s.identity);assert.deepEqual(x.bytes,s.bytes);}
  const fresh=names.find(n=>!seed.some(s=>s.name===n));assert.ok(fresh);
  assert.deepEqual(decodeDiagnosticSegment(fresh.slice(13,-6),p.read(fresh).bytes,known).rows,current.r.snapshot());
  const dir=join(root,'diagnostics-v1');
  const total=readdirSync(dir).reduce((n,name)=>n+readFileSync(join(dir,name)).length,0);
  assert.ok(total<=35*1024*1024);
  h.close();
 }finally{store?.close();rmSync(root,{recursive:true,force:true});}
});
test('DIAG03A2-N06 changed ACL in isolated fixture denies read and deletion, without changing other paths',()=>{
 const root=base();let store;
 try{
  store=createFileProjectStore({dir:root});const p=store.openDiagnosticHistory();assert.ok(p);
  const a=segment(),name=diagnosticSegmentName(a.id);p.publish(a.id,a.bytes);const x=p.read(name);
  const file=join(root,'diagnostics-v1',name);
  // Only the synthetic diagnostic fixture is changed; never user or project ACLs.
  const acl=spawnSync('icacls.exe',[file,'/inheritance:e'],{encoding:'utf8',windowsHide:true});
  assert.equal(acl.status,0,acl.stderr);
  assert.throws(()=>p.read(name));assert.throws(()=>p.removeVerified(name,x.identity,x.bytes));
  const h=createDiagnosticHistory(p,'run-'+randomUUID(),known);assert.equal(h.health().state,'degraded');
  assert.deepEqual(readFileSync(file),a.bytes);
 }finally{store?.close();rmSync(root,{recursive:true,force:true});}
});

test('DIAG03B-N01 actual managed HTTP historical page after native Store restart, no mutation on read',async()=>{
 const root=base();let store,server;
 try{
  store=createFileProjectStore({dir:root});const p=store.openDiagnosticHistory();assert.ok(p);
  const a=segment();p.publish(a.id,a.bytes);const name=diagnosticSegmentName(a.id),before=p.read(name);store.close();store=undefined;
  const rec=createDiagnosticRecorder([]);
  server=await createShellServer({managedStore:{dir:root},port:0,diagnosticLogger:rec.logger,diagnosticRecorder:rec});
  const url=server.url,t=(await(await fetch(url+'/api/session-token')).json()).token;
  const health=await(await fetch(url+'/api/health')).json();
  const response=await fetch(url+'/api/diagnostics/read',{method:'POST',headers:{'content-type':'application/json','x-ws-token':t,origin:url},body:JSON.stringify({source:'history',workspaceKey:health.workspaceKey??null})});
  assert.equal(response.status,200);const b=await response.json();assert.equal(b.source,'history');assert.equal(b.scope,'managed-host');assert.deepEqual(b.rows,a.r.snapshot());assert.equal(b.hasMore,false);
  assert.deepEqual(readdirSync(join(root,'diagnostics-v1')).sort(),['owner-v1',name].sort());
  await server.close();server=undefined;store=createFileProjectStore({dir:root});const after=store.openDiagnosticHistory().read(name);assert.equal(after.identity,before.identity);assert.deepEqual(after.bytes,before.bytes);
 }finally{await server?.close();store?.close();rmSync(root,{recursive:true,force:true});}
});
