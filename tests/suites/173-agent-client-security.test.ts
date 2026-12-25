import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAgentClient} from '../../apps/shell/src/client/agent-client.ts';

const blocked={version:1,engine:'dsh',state:'blocked',reason:'isolation-unverified',executionEnabled:false};
function installFetch(agentStatus:unknown){
 const original=globalThis.fetch;
 const calls:Array<{url:string;init?:RequestInit}>=[];
 globalThis.fetch=async(input,init)=>{
  const url=String(input);calls.push({url,init});
  if(url.endsWith('/api/extensions/ai/availability'))return new Response(JSON.stringify({status:'APPLIED',available:true}),{status:200,headers:{'content-type':'application/json'}});
  if(url==='/api/session-token')return new Response(JSON.stringify({token:'synthetic-session-token'}),{status:200,headers:{'content-type':'application/json'}});
  if(url==='/api/extensions/ai/agent-status')return new Response(JSON.stringify(agentStatus),{status:200,headers:{'content-type':'application/json'}});
  throw new Error('unexpected fetch '+url);
 };
 return {calls,restore(){globalThis.fetch=original;}};
}
test('DSH-VERIFY-02-01 accepts only the exact blocked v1 status contract',async()=>{
 const mock=installFetch(blocked),client=createAgentClient(()=>true),controller=new AbortController();
 try{
  assert.deepEqual(await client.status('project-1',controller.signal),blocked);
  assert.equal(mock.calls.filter(x=>x.url==='/api/extensions/ai/agent-status').length,1);
  const request=mock.calls.find(x=>x.url==='/api/extensions/ai/agent-status');
  assert.ok(request?.init);
  assert.equal(request.init.method,'POST');
  const body=request.init.body;
  if(typeof body!=='string')throw new TypeError('expected serialized agent status request body');
  assert.deepEqual(JSON.parse(body),{projectId:'project-1'});
 }finally{mock.restore();}
});
test('DSH-VERIFY-02-02 rejects optimistic, unknown, malformed and mismatched status responses',async()=>{
 const invalid=[
  {...blocked,executionEnabled:true},
  {...blocked,state:'ready'},
  {...blocked,state:'unknown'},
  {...blocked,version:2},
  {...blocked,engine:'other'},
  {...blocked,reason:undefined},
  {...blocked,reason:'ready'},
  {...blocked,executionEnabled:undefined},
  null,
  [],
  'blocked',
 ];
 for(const status of invalid){
  const mock=installFetch(status),client=createAgentClient(()=>true),controller=new AbortController();
  try{await assert.rejects(client.status('project-1',controller.signal),/Agent 状态未确认|Agent 响应异常/);}
  finally{mock.restore();}
 }
});
test('DSH-VERIFY-02-03 fails closed when the host status endpoint returns non-2xx',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(input)=>{
  const url=String(input);calls++;
  if(url.endsWith('/api/extensions/ai/availability'))return new Response(JSON.stringify({status:'APPLIED',available:true}),{status:200});
  if(url==='/api/session-token')return new Response(JSON.stringify({token:'synthetic-session-token'}),{status:200});
  if(url==='/api/extensions/ai/agent-status')return new Response(JSON.stringify(blocked),{status:503});
  throw new Error('unexpected fetch '+url);
 };
 try{await assert.rejects(createAgentClient(()=>true).status('project-1',new AbortController().signal),/Agent 状态未确认/);assert.equal(calls,3);}
 finally{globalThis.fetch=original;}
});
test('DSH-VERIFY-02-04 rejects status lookup after authorization is revoked',async()=>{
 const original=globalThis.fetch;let allowed=true;
 globalThis.fetch=async(input)=>{
  const url=String(input);
  if(url.endsWith('/api/extensions/ai/availability'))return new Response(JSON.stringify({status:'APPLIED',available:true}),{status:200});
  if(url==='/api/session-token')return new Response(JSON.stringify({token:'synthetic-session-token'}),{status:200});
  if(url==='/api/extensions/ai/agent-status'){allowed=false;return new Response(JSON.stringify(blocked),{status:200});}
  throw new Error('unexpected fetch '+url);
 };
 try{await assert.rejects(createAgentClient(()=>allowed).status('project-1',new AbortController().signal),/真实托管模式可用/);}
 finally{globalThis.fetch=original;}
});
