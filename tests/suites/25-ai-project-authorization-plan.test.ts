import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseAiProjectGrantEdit} from '../../packages/contracts/ai-project-authorization.ts';
import {planAiProjectGrant} from '../../apps/server/src/ai-project-authorization-plan.ts';
const revision='a'.repeat(64),a={projectId:'a',rootToken:'1:2:3'},b={projectId:'b',rootToken:'1:2:4'};
const snapshot={revision,grants:[a],eligible:[{...a,name:'A'},{...b,name:'B'}]};
const edit=(projectId:string,operation:'grant'|'revoke'='grant')=>({expectedRevision:revision,projectId,operation});
test('AUTH01-01 grant adds one trusted identity and preserves unrelated grants',()=>{
 const p=planAiProjectGrant(snapshot,edit('b'));assert.equal(p.status,'ready');
 if(p.status!=='ready')assert.fail();
 assert.deepEqual(p.next,[a,b]);assert.deepEqual(p.target,b);assert.ok(Object.isFrozen(p.next)&&p.next.every(Object.isFrozen));assert.deepEqual(snapshot.grants,[a]);
});
test('AUTH01-02 revoke only AI grant even if project no longer available',()=>{
 const p=planAiProjectGrant({...snapshot,eligible:[]},edit('a','revoke'));assert.equal(p.status,'ready');
 if(p.status!=='ready')assert.fail();assert.deepEqual(p.next,[]);assert.deepEqual(p.target,a);
});
test('AUTH01-03 deny unregistered root and reject stale revision or identity replacement',()=>{
 assert.equal(planAiProjectGrant(snapshot,edit('unknown')).status,'denied');
 assert.equal(planAiProjectGrant(snapshot,{...edit('b'),expectedRevision:'b'.repeat(64)}).status,'conflict');
 assert.equal(planAiProjectGrant({...snapshot,eligible:[{...a,rootToken:'9:9:9',name:'A'}]},edit('a')).status,'conflict');
 assert.equal(planAiProjectGrant(snapshot,edit('a')).status,'unchanged');
 assert.equal(planAiProjectGrant(snapshot,edit('b','revoke')).status,'unchanged');
});
test('AUTH01-04 renderer cannot specify path, root identity, approval, all projects or getters',()=>{
 let invoked=0;const getter=Object.defineProperty(edit('b'),'projectId',{enumerable:true,get(){invoked++;return 'b';}});
 for(const raw of [null,[],{...edit('b'),rootToken:b.rootToken},{...edit('b'),path:'C:/private'},{...edit('b'),approved:true},{...edit('b'),operation:'all'},{...edit('b'),projectId:''},{...edit('b'),projectId:'x\u0000y'},getter])assert.equal(parseAiProjectGrantEdit(raw),null);
 assert.equal(invoked,0);
});
test('AUTH01-05 limits and duplicate/malformed trusted rows fail closed',()=>{
 const grants=Array.from({length:128},(_,i)=>({projectId:'p'+i,rootToken:'1:2:'+i}));
 assert.equal(planAiProjectGrant({...snapshot,grants},edit('b')).status,'limit');
 assert.equal(planAiProjectGrant({...snapshot,grants:[a,a]},edit('b')).status,'invalid');
 assert.equal(planAiProjectGrant({...snapshot,eligible:[{...b,name:'B'},{...b,name:'B2'}]},edit('b')).status,'invalid');
 assert.equal(planAiProjectGrant({...snapshot,eligible:[{...b,name:'B',rootToken:'untrusted'}]},edit('b')).status,'invalid');
});
