import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAgentProposalPort} from '../../apps/server/src/ai-tool-proposal-port.ts';
import {createToolApprovalGateway} from '../../apps/server/src/ai-tool-approval.ts';
const scope={actorId:'a',projectId:'p',rootToken:'1:2:3',sessionId:'s',runId:'r',path:'doc.md',kind:'edit'};
function fixture(observe){
 let active=true,reads=0,writes=0,seen;
 const gate=createToolApprovalGateway({allow:()=>active,observe:async()=>{reads++;await observe?.();return {kind:'file',identity:'wsid1:1:2',birthtimeNs:'123',parentToken:'p',revision:'1',text:'old'};},commit:async()=>{writes++;return 'committed';}});
 const port=createAgentProposalPort({propose:async(...args)=>{const r=await gate.propose(...args);if(r.status==='proposed')seen=r.proposal;return r;},revokeRun:r=>gate.revokeRun(r)},scope,()=>active);
 const request={grantId:port.grantId,requestId:'one',after:'new'};
 return {gate,port,request,reads:()=>reads,writes:()=>writes,seen:()=>seen,revoke:()=>{active=false;}};
}
test('MCP01 opaque grant only accepts proposal fields; no actor, raw path or approval fields',async()=>{
 const f=fixture();
 for(const value of [{...f.request,grantId:'foreign'},{...f.request,path:'other.md'},{...f.request,actorId:'a'},{...f.request,ticket:'fake'}]){
  assert.equal((await f.port.propose(value)).status,'denied');
 }
 assert.equal(f.reads(),0);
 const p=await f.port.propose(f.request);assert.equal(p.status,'proposed');assert.deepEqual(Object.keys(p).sort(),['proposalId','status']);assert.equal(f.writes(),0);
 assert.equal((await f.port.propose(f.request)).status,'denied');assert.equal(f.reads(),1);
 f.port.close();const before=f.seen();assert.equal(f.gate.approve('a',before.proposalId,before.digest).status,'denied');
});
test('MCP02 close during pending observation revokes late proposal and denies concurrent request',async()=>{
 let release,enter;const entered=new Promise(r=>enter=r),wait=new Promise(r=>release=r);
 const f=fixture(async()=>{enter();await wait;});
 const pending=f.port.propose(f.request);await entered;
 assert.equal((await f.port.propose({...f.request,requestId:'two'})).status,'denied');
 f.port.close();release();assert.equal((await pending).status,'denied');
 const late=f.seen();if(late)assert.equal(f.gate.approve('a',late.proposalId,late.digest).status,'denied');
 assert.equal(f.writes(),0);
});
