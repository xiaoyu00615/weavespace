import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createToolApprovalGateway} from '../../apps/server/src/ai-tool-approval.ts';
const scope={actorId:'local',projectId:'p',rootToken:'1:2:3',sessionId:'s',runId:'r',path:'docs/a.md',kind:'edit'};
function fixture(){
 let allowed=true,now=1000,evidence={kind:'file',identity:'wsid1:1:2',birthtimeNs:'123',parentToken:'parent',revision:'1',text:'old'},writes=0,reads=0,behavior='committed';
 const g=createToolApprovalGateway({allow:s=>allowed&&JSON.stringify(s)===JSON.stringify(scope),now:()=>now,
 observe:async()=>{reads++;return {...evidence};},commit:async(p,permit)=>{if(!permit())return 'rejected';writes++;assert.equal(p.after,'new');return behavior;}});
 return {g,change:patch=>Object.assign(evidence,patch),revoke:()=>{allowed=false;},expire:()=>{now+=120001;},unknown:()=>{behavior='unknown';},writes:()=>writes,reads:()=>reads};
}
async function proposal(f){const r=await f.g.propose(scope,'new');assert.equal(r.status,'proposed');return r.proposal;}
function approve(f,p){const a=f.g.approve('local',p.proposalId,p.digest);assert.equal(a.status,'approved');return a.ticket;}
test('A01 preview exact content and digest; no write until explicit approval',async()=>{
 const f=fixture(),p=await proposal(f);assert.equal(p.before.text,'old');assert.equal(p.after,'new');assert.equal(f.writes(),0);
 assert.equal((await f.g.commit('local',p.proposalId,'fake')).status,'denied');
 assert.equal(f.g.approve('foreign',p.proposalId,p.digest).status,'denied');
 assert.equal(f.g.approve('local',p.proposalId,'wrong').status,'denied');
 const t=approve(f,p);assert.equal(f.g.approve('local',p.proposalId,p.digest).status,'denied');
 assert.equal((await f.g.commit('local',p.proposalId,t)).status,'committed');
 assert.equal((await f.g.commit('local',p.proposalId,t)).status,'denied');assert.equal(f.writes(),1);
});
test('A02 changed bytes, parent or revision rejects stale approval without write',async()=>{
 for(const patch of [{text:'changed'},{parentToken:'other'},{revision:'2'},{birthtimeNs:'124'},{identity:'wsid1:1:3'}]){
  const f=fixture(),p=await proposal(f),t=approve(f,p);f.change(patch);
  assert.equal((await f.g.commit('local',p.proposalId,t)).status,'rejected');assert.equal(f.writes(),0);
 }
});
test('A03 cross project, reserved path, raw path and destructive operation denied before observation',async()=>{
 const f=fixture();for(const s of [{...scope,projectId:'foreign'},{...scope,path:'.weavespace/ai.txt'},{...scope,path:'../x.md'},{...scope,kind:'delete'},{...scope,path:'a.exe'}])assert.equal((await f.g.propose(s,'new')).status,'denied');
 assert.equal(f.reads(),0);assert.equal(f.writes(),0);
});
test('A04 expiry, revoked authority and run revocation invalidate approved tickets',async()=>{
 for(const action of [f=>f.expire(),f=>f.revoke(),f=>f.g.revokeRun('r')]){
  const f=fixture(),p=await proposal(f),t=approve(f,p);action(f);
  assert.equal((await f.g.commit('local',p.proposalId,t)).status,'denied');assert.equal(f.writes(),0);
 }
});
test('A05 unknown result consumes ticket; no replay or automatic retry',async()=>{
 const f=fixture(),p=await proposal(f),t=approve(f,p);f.unknown();
 assert.equal((await f.g.commit('local',p.proposalId,t)).status,'unknown');
 assert.equal((await f.g.commit('local',p.proposalId,t)).status,'denied');assert.equal(f.writes(),1);
});
test('A06 concurrent commit consumes ticket before await; rejection invalidates proposal',async()=>{
 const f=fixture(),p=await proposal(f),t=approve(f,p);
 const r=await Promise.all([f.g.commit('local',p.proposalId,t),f.g.commit('local',p.proposalId,t)]);
 assert.deepEqual(r.map(x=>x.status).sort(),['committed','denied']);assert.equal(f.writes(),1);
 const p2=await proposal(f);assert.equal(f.g.reject('local',p2.proposalId),true);assert.equal(f.g.approve('local',p2.proposalId,p2.digest).status,'denied');
});
test('A07 create requires absent target and binds observed parent',async()=>{
 const s={...scope,kind:'create'};let exists=false,writes=0;
 const g=createToolApprovalGateway({allow:()=>true,observe:async()=>exists?{kind:'file',identity:'wsid1:1:2',birthtimeNs:'123',parentToken:'p',revision:'1',text:'old'}:{kind:'absent',parentToken:'p'},commit:async()=>{writes++;return 'committed';}});
 const p=(await g.propose(s,'new')).proposal;assert.ok(p);const t=g.approve('local',p.proposalId,p.digest).ticket;exists=true;
 assert.equal((await g.commit('local',p.proposalId,t)).status,'rejected');assert.equal(writes,0);assert.equal((await g.propose(s,'new')).status,'denied');
});
