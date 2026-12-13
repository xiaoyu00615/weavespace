import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDiagnosticRecorder,diagnosticResult} from '../../packages/observability/index.ts';
import {createShellServer} from '../../apps/server/src/server.ts';

test('DIAG02B1-01 real Host open/edit/save and stale conflict are command facts; no content or path',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ws-diag-business-')),name='private-path-canary.md',body='private-draft-canary';
 const r=createDiagnosticRecorder([]);
 let server:Awaited<ReturnType<typeof createShellServer>>|undefined;
 try{
  await writeFile(join(root,name),'before','utf8');
  server=await createShellServer({rootDir:root,port:0,diagnosticLogger:r.logger});
  const post=async(path:string,data:unknown)=>{const res=await fetch(server!.url+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});return {http:res.status,body:await res.json() as {status:string;document:{sessionId:string;viewId:string;baseVersion:string}}};};
  const opened=await post('/api/open',{path:name});assert.equal(opened.http,200);
  const {sessionId,viewId,baseVersion}=opened.body.document;
  assert.equal((await post('/api/edit',{sessionId,viewId,buffer:body})).http,200);
  const saved=await post('/api/save',{sessionId,viewId,expectedVersion:baseVersion});assert.equal(saved.body.status,'COMMITTED');
  assert.equal(await readFile(join(root,name),'utf8'),body);
  const stale=await post('/api/save',{sessionId,viewId,expectedVersion:baseVersion});assert.equal(stale.body.status,'CONFLICT');
  const rows=r.snapshot();
  assert.deepEqual(rows.filter(x=>x.module==='command').map(x=>[x.commandType,x.result]),[['document.open','APPLIED'],['document.applyEdit','APPLIED'],['document.save','APPLIED'],['document.save','REJECTED']]);
  for(const secret of [root,name,body,sessionId,viewId])assert.equal(JSON.stringify(rows).includes(secret),false);
 }finally{await server?.close();await rm(root,{recursive:true,force:true});}
});
test('DIAG02B1-02 allowlisted file/AI operation names; replay not a new mutation',()=>{
 const r=createDiagnosticRecorder([]);
 r.logger.info('FILE_OPERATION_REPLAY',{action:'trash',result:'APPLIED',path:'private-canary'});
 r.logger.info('FILE_OPERATION_RESULT',{action:'move',result:'UNKNOWN'});
 r.logger.info('AI_REQUEST_RESULT',{action:'send-images',result:diagnosticResult('completed'),body:'private-canary'});
 r.logger.info('AI_REQUEST_RESULT',{action:'private-canary',result:diagnosticResult('unrecognized')});
 const rows=r.snapshot();
 assert.deepEqual(rows.map(x=>[x.event,x.action,x.result]),[['FILE_OPERATION_REPLAY','trash','APPLIED'],['FILE_OPERATION_RESULT','move','UNKNOWN'],['AI_REQUEST_RESULT','send-images','COMPLETED'],['AI_REQUEST_RESULT',undefined,'UNKNOWN']]);
 assert.equal(JSON.stringify(rows).includes('private-canary'),false);
});
