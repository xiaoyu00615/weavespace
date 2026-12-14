import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {probeDevEndpoint,diagnoseDevEndpoints,proxyStatus,publicProbe} from '../../tools/dev/v01-diagnostics.mjs';
import {probeLocalHealth,checkLocalDiagnostics,hostIdentityStatus} from '../../apps/shell/src/client/local-diagnostics.ts';
const key='a'.repeat(64);
const good={status:'APPLIED',mode:'live',workspaceMode:'multi',workspaceKey:key};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
async function fixture(handler,fn){
 const server=createServer(handler);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{await fn(server.address().port);}
 finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
test('D10-01 CLI real HTTP diagnostics are parallel, bounded and do not expose raw response fields',async()=>{
 const seen=[];
 await fixture((req,res)=>{
  seen.push([req.method,req.url]);
  if(req.url==='/'){res.writeHead(200,{'content-type':'text/html'});res.end('shell');return;}
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(req.url==='/api/health'?{...good,secret:'never-report'}:{status:'APPLIED',available:false}));
 },async port=>{
  const d=await diagnoseDevEndpoints(port,port);
  assert.equal(d.host.state,'ready');assert.equal(d.ui.state,'ready');assert.equal(d.ai.state,'disabled');
  assert.equal(d.proxyStatus,'workspace-match');assert.deepEqual(publicProbe(d.host),{elapsedMs:d.host.elapsedMs,state:'ready',diagnosticHistory:'unconfirmed'});
  assert.ok(Number.isSafeInteger(d.host.elapsedMs)&&d.host.elapsedMs>=0);
  assert.equal(JSON.stringify(d).includes('never-report'),false);
  assert.equal(seen.length,4);assert.ok(seen.every(([method])=>method==='GET'));
  assert.equal(seen.filter(([,path])=>path==='/api/health').length,2);
 });
});
test('D10-02 CLI distinguishes invalid, legacy, empty identity, timeout and HTTP failure',async()=>{
 let response='invalid';
 await fixture((_req,res)=>{
  if(response==='hang')return;
  if(response==='http'){res.writeHead(503);res.end('secret');return;}
  res.setHeader('content-type','application/json');
  res.end(response==='invalid'?'{bad':JSON.stringify(response==='legacy'?{...good,workspaceMode:'legacy'}:{status:'APPLIED',mode:'live',workspaceMode:'multi'}));
 },async port=>{
  const probe=()=>probeDevEndpoint(port,'/api/health',1000);
  assert.equal((await probe()).state,'invalid-response');
  response='legacy';assert.equal((await probe()).state,'legacy');
  response='empty';const empty=await probe();assert.equal(empty.workspaceKey,null);
  assert.equal(proxyStatus(empty,empty),'identity-not-available');
  assert.equal(proxyStatus({state:'ready',workspaceKey:key},empty),'workspace-mismatch');
  response='http';const failure=await probe();assert.equal(failure.state,'http-error');assert.equal(failure.httpStatus,503);
  response='hang';assert.equal((await probeDevEndpoint(port,'/api/health',50)).state,'timeout');
 });
});
test('D10-03 renderer check sends only two bounded GETs and separates AI disabled from invalid',async()=>{
 const controller=new AbortController(),calls=[];
 const fetcher=async(path,init)=>{calls.push({path,init});return json(path==='/api/health'?good:{status:'APPLIED',available:false});};
 const d=await checkLocalDiagnostics(controller.signal,fetcher);
 assert.equal(d.host.state,'ready');assert.equal(d.ai.state,'disabled');
 assert.equal(hostIdentityStatus(d.host,key,true),'match');assert.equal(hostIdentityStatus(d.host,'b'.repeat(64),true),'mismatch');
 assert.equal(hostIdentityStatus(d.host,key,false),'unconfirmed');assert.equal(calls.length,2);
 for(const {init} of calls){assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');assert.equal(init.headers,undefined);}
 assert.equal((await probeLocalHealth('/api/extensions/ai/availability',controller.signal,async()=>json({status:'APPLIED'}))).state,'invalid-response');
 assert.equal((await probeLocalHealth('/api/health',controller.signal,async()=>json({status:'APPLIED',mode:'live',workspaceMode:'multi',workspaceKey:'invalid'}))).state,'invalid-response');
});
test('D10-04 cancelled or stalled renderer request cannot claim ready',async()=>{
 const controller=new AbortController();
 const stalled=(_path,init)=>new Promise((_resolve,reject)=>{
  if(init.signal.aborted)reject(init.signal.reason);
  else init.signal.addEventListener('abort',()=>reject(init.signal.reason),{once:true});
 });
 // Keep the isolated test event loop alive while AbortSignal.timeout's unref timer fires.
 const keep=setInterval(()=>{},100);
 try{
  assert.equal((await probeLocalHealth('/api/health',controller.signal,stalled,30)).state,'timeout');
  const pending=probeLocalHealth('/api/health',controller.signal,stalled,1000);controller.abort();
  assert.equal((await pending).state,'cancelled');
 }finally{clearInterval(keep);}
});

test('D10-R2 diagnostic history status is an enum, never raw payload or workspace identity',async()=>{
 let diagnosticHistory='ready';
 await fixture((_req,res)=>{
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({...good,diagnosticHistory,secret:'never-report'}));
 },async port=>{
  for(const state of ['ready','memory-only','degraded','secret-value',{secret:'never-report'}]){
   diagnosticHistory=state;
   const result=publicProbe(await probeDevEndpoint(port,'/api/health'));
   assert.deepEqual(result,{state:'ready',elapsedMs:result.elapsedMs,diagnosticHistory:typeof state==='string'&&['ready','memory-only','degraded'].includes(state)?state:'unconfirmed'});
   assert.ok(Number.isSafeInteger(result.elapsedMs)&&result.elapsedMs>=0);
   assert.ok(!JSON.stringify(result).includes(key));
  }
 });
});
