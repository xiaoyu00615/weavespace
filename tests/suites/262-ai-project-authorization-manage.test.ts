import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
 parseAiProjectGrantManage,
 parseAiProjectGrantOutcome,
 aiProjectGrantOutcomeHttpStatus,
} from '../../packages/contracts/ai-project-authorization.ts';
import {createAiProjectAdmission} from '../../apps/server/src/ai-project-admission.ts';
import {createAiProjectAuthorizationEdit} from '../../apps/server/src/ai-project-authorization-edit.ts';
import {buildAiProjectGrantView} from '../../apps/server/src/ai-project-authorization-manage.ts';
import {
 projectAuthorizationApprovalText,
 PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,
} from '../../apps/server/src/ai-project-authorization-approval.ts';

const revision='a'.repeat(64);
const row={projectId:'project-a',name:'项目 A',state:'authorized',canGrant:false,canRevoke:true};

test('AUTH03-M01 management view parser accepts only the exact public shape',()=>{
 const view={status:'ready',revision,projects:[row,{projectId:'project-b',name:'项目 B',state:'not-authorized',canGrant:true,canRevoke:false}]};
 assert.deepEqual(parseAiProjectGrantManage(view),view);
 assert.deepEqual(parseAiProjectGrantManage({status:'ready',revision,projects:[]}),{status:'ready',revision,projects:[]});
 for(const bad of [
  null,{status:'unavailable'},{status:'ready',revision:'bad',projects:[]},
  {status:'ready',revision,projects:[row],extra:true},
  {status:'ready',revision,projects:[{...row,rootToken:'1:2:3'}]},
  {status:'ready',revision,projects:[{...row,canGrant:'true'}]},
  {status:'ready',revision,projects:[{...row,state:'unknown'}]},
  {status:'ready',revision,projects:[row,row]},
  {status:'ready',revision,projects:new Array(513).fill(row).map((r,i)=>({...r,projectId:'p'+i}))},
 ])assert.equal(parseAiProjectGrantManage(bad),null);
});

test('AUTH03-M02 edit outcomes use the fixed HTTP mapping',()=>{
 const cases={committed:200,unchanged:200,conflict:409,busy:409,invalid:400,denied:403,unavailable:503,unknown:503};
 for(const [outcome,status] of Object.entries(cases)){
  assert.equal(parseAiProjectGrantOutcome(outcome),outcome);
  assert.equal(aiProjectGrantOutcomeHttpStatus(outcome as keyof typeof cases),status);
 }
 for(const bad of ['ok','',null,1,{},'APPROVED'])assert.equal(parseAiProjectGrantOutcome(bad),null);
});

test('AUTH03-M03 revoke blocks new requests while approval is pending and releases on refusal',async()=>{
 const grant={projectId:'project-a',rootToken:'1:2:3'};
 const admission=createAiProjectAdmission([grant]);
 let approveCalls=0;
 let resolveApproval:(value:boolean)=>void=()=>{};
 const hold=new Promise<boolean>(resolve=>{resolveApproval=resolve;});
 const edit=createAiProjectAuthorizationEdit({
  enabled:()=>true,ownsStore:()=>true,
  readSnapshot:()=>({revision,grants:[grant],eligible:[{...grant,name:'项目 A'}]}),
  approve:()=>{approveCalls++;return hold;},
  tryReserveProject:id=>admission.tryReserveProject(id),
  blockProject:id=>admission.tryBlockProject(id),
  withCommit:work=>work(),
  commit:async()=> 'verified',
  publish:next=>admission.publish(next),
  restrict:id=>admission.restrict(id),
 });
 const request={signal:new AbortController().signal,isAuthorized:()=>true};
 const pending=edit.edit({expectedRevision:revision,projectId:'project-a',operation:'revoke'},request);
 assert.equal(admission.begin('project-a'),null,'new request must be refused during the revoke window');
 assert.equal(admission.rootToken('project-a'),'1:2:3','in-flight authorization is unchanged before commit');
 resolveApproval(false);
 assert.equal(await pending,'denied');
 const release=admission.begin('project-a');
 assert.notEqual(release,null,'refusal must release the temporary block');
 release?.();
 assert.equal(approveCalls,1);
});

test('AUTH03-M04 revoke refuses busy before approval when a request is active',async()=>{
 const grant={projectId:'project-a',rootToken:'1:2:3'};
 const admission=createAiProjectAdmission([grant]);
 let approveCalls=0;
 const release=admission.begin('project-a');
 assert.notEqual(release,null);
 const edit=createAiProjectAuthorizationEdit({
  enabled:()=>true,ownsStore:()=>true,
  readSnapshot:()=>({revision,grants:[grant],eligible:[{...grant,name:'项目 A'}]}),
  approve:async()=>{approveCalls++;return true;},
  tryReserveProject:id=>admission.tryReserveProject(id),
  blockProject:id=>admission.tryBlockProject(id),
  withCommit:work=>work(),
  commit:async()=> 'verified',
  publish:next=>admission.publish(next),
  restrict:id=>admission.restrict(id),
 });
 const outcome=await edit.edit({expectedRevision:revision,projectId:'project-a',operation:'revoke'},{signal:new AbortController().signal,isAuthorized:()=>true});
 assert.equal(outcome,'busy');
 assert.equal(approveCalls,0,'busy revoke must not open a native approval');
 assert.equal(admission.rootToken('project-a'),'1:2:3');
 release?.();
});

test('AUTH03-M05 project authorization approval shows only trusted fields in a topmost prompt',()=>{
 const text=projectAuthorizationApprovalText({operation:'grant',name:'项目 A\n伪造行',rootDir:'D:\\Projects\\A'});
 assert.match(text,/允许普通 AI 访问该项目/);
 assert.match(text,/项目 A\\u000a伪造行/);
 assert.match(text,/D:\\Projects\\A/);
 assert.equal(text.includes('项目 A\n伪造行'),false,'raw newline in the display name must be escaped');
 const revoke=projectAuthorizationApprovalText({operation:'revoke',name:'项目 A'});
 assert.match(revoke,/撤销普通 AI 对该项目的访问/);
 assert.match(revoke,/当前不可读/);
 assert.match(PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,/\$form\.TopMost = \$true/);
 assert.match(PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,/\$form\.ShowInTaskbar = \$true/);
 assert.match(PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,/'确认此操作'/);
 assert.match(PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,/'拒绝'/);
 assert.match(PROJECT_AUTHORIZATION_APPROVAL_SCRIPT,/\[Console\]::In\.ReadToEnd\(\)/);
});

test('AUTH03-M06 management rows expose capability hints without paths or tokens',()=>{
 const view=buildAiProjectGrantView({
  revision,
  visible:[
   {projectId:'project-a',name:'项目 A',status:'READY'},
   {projectId:'project-b',name:'项目 B',status:'READY'},
   {projectId:'project-c',name:'项目 C',status:'READY'},
   {projectId:'project-d',name:'项目 D',status:'UNAVAILABLE'},
  ],
  grantedIds:['project-a','project-c','project-d','project-gone','project-blocked'],
  stateOf:id=>id==='project-a'?'authorized':id==='project-b'?'not-authorized':'unavailable',
  isGranted:id=>['project-a','project-c','project-d','project-gone','project-blocked'].includes(id),
  isRestricted:id=>id==='project-blocked',
 });
 assert.ok(view);
 assert.deepEqual(view.projects,[
  {projectId:'project-a',name:'项目 A',state:'authorized',canGrant:false,canRevoke:true},
  {projectId:'project-b',name:'项目 B',state:'not-authorized',canGrant:true,canRevoke:false},
  {projectId:'project-c',name:'项目 C',state:'unavailable',canGrant:false,canRevoke:true},
  {projectId:'project-d',name:'项目 D',state:'unavailable',canGrant:false,canRevoke:true},
  {projectId:'project-gone',name:'project-gone',state:'unavailable',canGrant:false,canRevoke:true},
 ]);
 const parsed=parseAiProjectGrantManage({status:'ready',...view});
 assert.deepEqual(parsed,{status:'ready',...view});
});
