import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {exerciseDialog,presentProjectDialog} from './fixtures/auth-04b2-dialog-harness.mjs';
import {runProviderApproval} from '../../apps/server/src/ai-provider-native-approval.ts';

const signal=()=>new AbortController().signal;

test('AUTH04B2 transport receives only the fixed action and the original signal',async()=>{
 const request=signal();
 let calls=0;
 const transport=async(script,action,received,limit)=>{
  calls++;assert.equal(action,'revoke');assert.equal(received,request);assert.equal(limit,16);
  assert.match(script,/AUTH-04B2 示例项目/);
  assert.match(script,/\$form\.ActiveControl = \$deny/);
  return 'approval-unavailable';
 };
 assert.equal(await presentProjectDialog('revoke',request,transport),'approval-unavailable');
 assert.equal(await presentProjectDialog('unknown',request,transport),'approval-unavailable');
 assert.equal(calls,1,'unsupported action must not invoke the presenter');
});

for(const [operation,grantExists] of [['grant',true],['revoke',false]]){
 test('AUTH04B2 isolated transaction commits after modeled positive decision: '+operation,async()=>{
  const out=await exerciseDialog({operation,signal:signal(),present:async action=>{
   assert.equal(action,operation);return true;
  }});
  assert.deepEqual(out,{decision:'approved',result:'committed',receiptChanged:true,commitWrites:1,grantExists});
 });
}

for(const [label,value,decision] of [
 ['negative',false,'declined'],
 ['timeout','approval-timeout','timeout'],
 ['unavailable','approval-unavailable','unavailable'],
 ['unexpected non-boolean outcome','APPROVED','unavailable'],
]){
 test('AUTH04B2 modeled '+label+' makes no receipt write',async()=>{
  const out=await exerciseDialog({operation:'revoke',signal:signal(),present:async()=>value});
  assert.deepEqual(out,{decision,result:'denied',receiptChanged:false,commitWrites:0,grantExists:true});
 });
}

test('AUTH04B2 request canceled during modeled presentation ignores a late positive decision',async()=>{
 const controller=new AbortController();
 const out=await exerciseDialog({operation:'grant',signal:controller.signal,present:async()=>{
  controller.abort();return true;
 }});
 assert.deepEqual(out,{decision:'approved',result:'denied',receiptChanged:false,commitWrites:0,grantExists:false});
});

test('AUTH04B2 actual transport refuses invalid payload without opening a desktop dialog',async()=>{
 const script=readFileSync(new URL('./fixtures/auth-04b2-project-dialog.ps1',import.meta.url),'utf8');
 // Windows positive transport witness: a genuine negative exit is distinct
 // from the unavailable result returned if the child cannot start.
 if(process.platform==='win32')assert.equal(await runProviderApproval('exit 1','invalid',signal(),16),false);
 // Windows sends this through PowerShell; Linux refuses transport up front.
 assert.equal(await runProviderApproval(script,'invalid',signal(),16),'approval-unavailable');
});

test('AUTH04B2 native approval transports keep the desktop prompt visible',()=>{
 const src=path=>readFileSync(new URL(path,import.meta.url),'utf8');
 for(const file of ['../../apps/server/src/ai-provider-native-approval.ts','../../apps/server/src/ai-catalog-approval.ts','../../apps/server/src/windows-native-confirmation.ts']){
  assert.doesNotMatch(src(file),/windowsHide\s*:\s*true/,file);
 }
 const presenter=src('./fixtures/auth-04b2-project-dialog.ps1');
 assert.match(presenter,/\$form\.TopMost\s*=\s*\$true/);
});
