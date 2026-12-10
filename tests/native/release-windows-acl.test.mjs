/**
 * REL-FINAL-04B: real Windows DACL denial on one disposable CI-created file.
 * No elevation, no real user project, no recursive ACL operations.
 * Historical S4R2-08 remains unchanged; this is its real supplemental evidence.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,realpathSync,lstatSync,readdirSync,rmSync,existsSync} from 'node:fs';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {join,dirname,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {createLocalProvider,mapStorageError} from '../../packages/storage/index.ts';

const digest=b=>createHash('sha256').update(b).digest('hex');
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
const original=Buffer.from('REL-FINAL-04B disposable original\n','utf8');
const psPrefix=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if ($PSVersionTable.PSEdition -ne 'Core' -or $PSVersionTable.PSVersion.Major -lt 7) { throw 'PowerShell 7 required' }
$p=$env:WS_ACL_FIXTURE_FILE
$root=$env:WS_ACL_FIXTURE_ROOT
if ([IO.Path]::GetFileName($p) -ne 'doc.md' -or [IO.Path]::GetDirectoryName($p) -ne $root) { throw 'Not an owned fixture file' }
if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { throw 'Fixture link refused' }
$section=[System.Security.AccessControl.AccessControlSections]::Access
$info=[IO.FileInfo]::new($p)
# Use the Windows .NET file-system ACL API, not PowerShell module autoload.
$acl=[IO.FileSystemAclExtensions]::GetAccessControl($info,$section)
`;
function powershell(root,file,body,sddl=''){
 // No interpolated path or external script. Only fixed scripts receive the owned fixture.
 assert.equal(dirname(file),root);assert.equal(basename(file),'doc.md');
 const result=spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(psPrefix+'\n'+body,'utf16le').toString('base64')],{
  env:{...process.env,WS_ACL_FIXTURE_ROOT:root,WS_ACL_FIXTURE_FILE:file,WS_ACL_ORIGINAL_DACL:sddl},
  encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:1024*1024
 });
 if(result.error||result.status!==0)throw Error('ACL fixture PowerShell failed: '+(result.error?.message??result.stderr??'unknown'));
 return result.stdout.trim();
}
const snapshot=(root,file)=>powershell(root,file,'$acl.GetSecurityDescriptorSddlForm($section)');
const deny=(root,file)=>powershell(root,file,String.raw`
$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User
$rights=[System.Security.AccessControl.FileSystemRights]::ReadData
$rule=[System.Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,[System.Security.AccessControl.AccessControlType]::Deny)
$acl.AddAccessRule($rule)
[IO.FileSystemAclExtensions]::SetAccessControl($info,$acl)
$actual=[IO.FileSystemAclExtensions]::GetAccessControl($info,$section)
$denies=@($actual.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | Where-Object {
 $_.IdentityReference.Value -eq $sid.Value -and $_.AccessControlType -eq 'Deny' -and ($_.FileSystemRights -band $rights) -eq $rights
})
if($denies.Count -eq 0){throw 'Explicit ReadData deny not present'}
'READ_DATA_DENY_VERIFIED'
`);
const restore=(root,file,sddl)=>powershell(root,file,String.raw`
$acl.SetSecurityDescriptorSddlForm($env:WS_ACL_ORIGINAL_DACL,$section)
[IO.FileSystemAclExtensions]::SetAccessControl($info,$acl)
([IO.FileSystemAclExtensions]::GetAccessControl($info,$section)).GetSecurityDescriptorSddlForm($section)
`,sddl);
// New files can begin with inherited ACEs but without the auto-inherited
// descriptor control flag. Windows may canonicalize that flag on the first
// DACL write. Establish an actual, stable on-disk fixture baseline BEFORE
// the denial test; never normalize/ignore any difference during restoration.
const prepareBaseline=(root,file)=>powershell(root,file,String.raw`
$before=$acl.GetSecurityDescriptorSddlForm($section)
$acl.SetSecurityDescriptorSddlForm($before,$section)
[IO.FileSystemAclExtensions]::SetAccessControl($info,$acl)
$after=([IO.FileSystemAclExtensions]::GetAccessControl($info,$section)).GetSecurityDescriptorSddlForm($section)
$b=[System.Security.AccessControl.RawSecurityDescriptor]::new($before)
$a=[System.Security.AccessControl.RawSecurityDescriptor]::new($after)
$bb=[byte[]]::new($b.DiscretionaryAcl.BinaryLength)
$ab=[byte[]]::new($a.DiscretionaryAcl.BinaryLength)
$b.DiscretionaryAcl.GetBinaryForm($bb,0)
$a.DiscretionaryAcl.GetBinaryForm($ab,0)
if([Convert]::ToBase64String($bb) -cne [Convert]::ToBase64String($ab)){throw 'Fixture baseline changed DACL entries'}
$delta=([int]$b.ControlFlags -bxor [int]$a.ControlFlags)
$allowed=[int][System.Security.AccessControl.ControlFlags]::DiscretionaryAclAutoInherited
if($delta -ne 0 -and $delta -ne $allowed){throw 'Unexpected fixture baseline control flag change'}
$after
`);
const permissionError=e=>e?.errorCode==='ERR_PERMISSION_DENIED';
const osPermission=e=>e?.code==='EACCES'||e?.code==='EPERM';
test('ACL-01–08 actual Windows ReadData denial, Provider mapping, preservation and cleanup',{timeout:90000},async()=>{
 assert.equal(process.platform,'win32','Windows required, no skip');
 assert.equal(process.env.GITHUB_ACTIONS,'true','only disposable GitHub CI');
 assert.equal(process.env.WS_RUN_ACL_FIXTURE,'1','explicit isolated test opt-in required');
 assert.ok(process.env.RUNNER_TEMP,'RUNNER_TEMP required');
 const parent=realpathSync.native(process.env.RUNNER_TEMP);
 const root=mkdtempSync(join(parent,'ws-acl-')),file=join(root,'doc.md');
 assert.ok(same(dirname(root),parent)&&same(realpathSync.native(root),root));
 let saved=null,restored=false,changed=false,primary=null;
 try{
  await writeFile(file,original,{flag:'wx'});
  assert.ok(lstatSync(file).isFile()&&!lstatSync(file).isSymbolicLink()&&same(realpathSync.native(file),file));
  // Preparation is confined to the just-created file, before ACL-01.
  const baseline=prepareBaseline(root,file);
  assert.equal(snapshot(root,file),baseline,'prepared on-disk DACL baseline');
  assert.equal(restore(root,file,baseline),baseline,'baseline must round-trip exactly before denial');
  assert.equal(snapshot(root,file),baseline,'baseline readback stable');
  console.log('ACL_BASELINE_ROUNDTRIP_VERIFIED');
  const provider=createLocalProvider({rootDir:root});
  const initial=await provider.stat('doc.md');
  assert.equal(initial.exists,true);assert.equal(initial.contentVersion,'sha256:'+digest(original));
  assert.deepEqual(await readFile(file),original);
  assert.equal((await provider.stat('missing.md')).exists,false);
  console.log('ACL-01 PASS initial bytes, version and missing-file control');
  saved=snapshot(root,file);
  assert.ok(saved.startsWith('D:'),'original DACL SDDL captured');
  assert.equal(saved,baseline,'capture actual stable pre-denial DACL');
  changed=true; // Restore even if application/verification of the deny rule fails.
  assert.equal(deny(root,file),'READ_DATA_DENY_VERIFIED');
  assert.notEqual(snapshot(root,file),saved,'DACL actually changed');
  console.log('ACL-02 PASS explicit current-runner ReadData deny on owned fixture');
  // Metadata remains accessible; content is actually denied by Windows.
  assert.equal((await stat(file)).isFile(),true);
  let code;
  await assert.rejects(()=>readFile(file),e=>{code=e.code;return osPermission(e);},'OS must deny reading real bytes');
  assert.equal(mapStorageError(Object.assign(Error('observed OS error'),{code})),'ERR_PERMISSION_DENIED');
  console.log('ACL-03 PASS native OS permission error '+code);
  await assert.rejects(()=>provider.stat('doc.md'),permissionError,'existing unreadable file must not become exists:false');
  console.log('ACL-04 PASS Provider.stat ERR_PERMISSION_DENIED');
  await assert.rejects(()=>provider.read('doc.md'),permissionError);
  console.log('ACL-05 PASS Provider.read ERR_PERMISSION_DENIED');
  for(const expected of [null,initial.contentVersion]){
   const result=await provider.writeConditional('doc.md','FORBIDDEN OVERWRITE\n',expected);
   assert.equal(result.status,'FAILED');assert.equal(result.errorCode,'ERR_PERMISSION_DENIED');
  }
  assert.deepEqual(readdirSync(root).sort(),['doc.md'],'no staging file or unexpected entry');
  console.log('ACL-06 PASS both create/overwrite conditional saves fail closed');
  assert.equal(restore(root,file,saved),saved,'original DACL restored');
  assert.equal(snapshot(root,file),saved,'DACL readback matches original');
  restored=true;
  assert.deepEqual(await readFile(file),original,'original bytes preserved');
  assert.equal(digest(await readFile(file)),digest(original));
  console.log('ACL-07 PASS original DACL and bytes restored/verified');
  const final=await provider.stat('doc.md');
  assert.equal(final.exists,true);assert.equal(final.contentVersion,initial.contentVersion);
  assert.equal((await provider.read('doc.md')).content,original.toString('utf8'));
 }catch(e){
  primary=e;console.error('ACL_PRIMARY_FAILURE',e?.stack??String(e));throw e;
 }finally{
  try{
   if(changed&&!restored){
    assert.equal(restore(root,file,saved),saved);
    assert.equal(snapshot(root,file),saved);restored=true;
   }
   // Do not attempt recursive deletion if ACL restoration cannot be verified.
   assert.ok(!changed||restored,'restore before cleanup');
   rmSync(root,{recursive:true,force:true});
   assert.equal(existsSync(root),false);
   console.log('ACL_CLEANUP_VERIFIED');
  }catch(cleanup){
   if(primary)throw new AggregateError([primary,cleanup],'ACL test and cleanup failed');
   throw cleanup;
  }
 }
 console.log('ACL-08 PASS normal Provider read/version after restore and verified cleanup');
});
