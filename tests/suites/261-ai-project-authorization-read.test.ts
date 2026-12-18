// Real HTTP acceptance graduated from its standalone RED entry point.
import '../acceptance/auth-02-project-authorization.test.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseAiProjectAuthorizationRead} from '../../packages/contracts/ai-project-authorization-read.ts';

const row={projectId:'project-a',name:'项目 A',state:'authorized'};
test('AUTH02-P01 project view preserves the three disjoint states and a verified empty workspace',()=>{
 for(const state of ['authorized','not-authorized','unavailable']){
  const view={status:'ready',projects:[{...row,state}]};
  assert.deepEqual(parseAiProjectAuthorizationRead(view),view);
 }
 assert.deepEqual(parseAiProjectAuthorizationRead({status:'ready',projects:[]}),{status:'ready',projects:[]});
 assert.equal(parseAiProjectAuthorizationRead({status:'unavailable',projects:[]}),null);
});

test('AUTH02-P02 only the public read schema is accepted',()=>{
 for(const field of ['rootDir','rootToken','credential','revision','canGrant','canRevoke']) {
  assert.equal(parseAiProjectAuthorizationRead({status:'ready',projects:[{...row,[field]:'fixture'}]}),null);
 }
 assert.equal(parseAiProjectAuthorizationRead({status:'ready',projects:[row],revision:'fixture'}),null);
 assert.equal(parseAiProjectAuthorizationRead({status:'ready',projects:[row,row]}),null);
 assert.equal(parseAiProjectAuthorizationRead({status:'ready',projects:[{...row,state:'unknown'}]}),null);
 assert.equal(parseAiProjectAuthorizationRead({status:'ready',projects:[{...row,name:''}]}),null);
});
