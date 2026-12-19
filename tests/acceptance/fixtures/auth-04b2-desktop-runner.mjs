/** Sequential desktop evaluation only. No UI automation, no app start, no real projects. */
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {manualCases} from './auth-04b2-dialog-harness.mjs';

const repo=fileURLToPath(new URL('../../../',import.meta.url));
const fixture=fileURLToPath(new URL('./auth-04b2-dialog-harness.mjs',import.meta.url));
const binding=join(repo,'packages','ai','native','windows','build','Release','ai_credential_vault.node');
const fullSHA=/^[0-9a-f]{40}$/;
const instructions=Object.freeze({
 'allow-grant':'核对示例项目和「允许」操作，再点击「确认此操作」。',
 'allow-revoke':'核对示例项目和「撤销」操作，再点击「确认此操作」。',
 reject:'点击「拒绝」，不要用窗口关闭按钮。',
 close:'点击窗口右上角 ×，不要点击「拒绝」。',
 timeout:'确认弹窗出现后不操作，等待超时自动关闭（最多约 60 秒）。',
 unavailable:'这是无效输入对照，不应出现弹窗。',
 disconnect:'确认弹窗出现，不操作，约 8 秒后发起方取消，观察弹窗消失。',
});
export function preflightRef(expected,actual,status){
 if(!fullSHA.test(expected??'')||expected!==actual)return 'sha-mismatch';
 if(status!=='')return 'dirty-checkout';
 return 'ready';
}

export function evidenceRow(caseId,child,observed){
 if(!Object.hasOwn(manualCases,caseId))throw Error('Unknown fixture case');
 if(child?.status!==0||child.signal||child.error||typeof child.stdout!=='string'||child.stdout.length>2048)
  return {caseId,status:'fixture-failed'};
 const [operation,decision,result,receiptChanged,commitWrites,grantExists]=manualCases[caseId];
 const required={caseId,operation,decision,result,receiptChanged,commitWrites,grantExists};
 let row;
 try{row=JSON.parse(child.stdout);}catch{return {caseId,status:'invalid-result'};}
 if(!row||typeof row!=='object'||Object.keys(row).length!==Object.keys(required).length||
    Object.entries(required).some(([key,val])=>!Object.hasOwn(row,key)||row[key]!==val))
  return {caseId,status:'invalid-result'};
 return {...required,status:observed===true?'operator-observed':'not-observed'};
}

async function safeRun(expected){
 const run=(command,argv,options={})=>spawnSync(command,argv,{
  cwd:repo,encoding:'utf8',windowsHide:true,timeout:5000,maxBuffer:8192,...options,
 });
 const revision=run('git',['rev-parse','HEAD']);
 const changes=run('git',['status','--porcelain=v1','--untracked-files=all']);
 if(revision.error||changes.error||revision.status!==0||changes.status!==0||
    preflightRef(expected,revision.stdout.trim(),changes.stdout)!=='ready')
  throw Error('检出版本不匹配或目录不干净；请使用固定 SHA 的干净测试副本。');
 if(!existsSync(binding))throw Error('请先构建仓库已有的 Windows 原生凭据模块。');
 if(!process.env.SystemRoot||!isAbsolute(process.env.SystemRoot))
  throw Error('Windows 系统目录不可用。');
 const pwsh=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const desktop=run(pwsh,['-NoProfile','-NonInteractive','-Command',
  'if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -le 0) { exit 2 }; [Console]::Write([Environment]::OSVersion.Version.Build)']);
 const build=desktop.stdout?.trim();
 if(desktop.error||desktop.status!==0||!/^\d{4,6}$/.test(build??''))
  throw Error('当前 Windows 会话未通过交互桌面检查。');

 // Create evidence only after explicit operator opt-in; do not store identity, workspace paths or raw logs.
 const prompt=createInterface({input:process.stdin,output:process.stdout});
 try{
  if((await prompt.question('确认这是专用测试账户或虚拟机，输入 TEST-ONLY 开始：')).trim()!=='TEST-ONLY')
   return 2;
  const destination=join(mkdtempSync(join(tmpdir(),'weavespace-auth04b2-evidence-')),'auth04b2-evidence.json');
  const record={kind:'AUTH-04B2 desktop evaluation',sha:expected,windowsBuild:Number(build),
   startedUtc:new Date().toISOString(),status:'incomplete',cases:[]};
  const save=()=>writeFileSync(destination,JSON.stringify(record,null,2)+'\n');
  save();
  console.log('验收记录（仅分享文件内容）：'+destination);
  for(const caseId of Object.keys(manualCases)){
   const proceed=await prompt.question('\n['+caseId+'] '+instructions[caseId]+' 按 Enter 继续，输入 q 结束：');
   if(proceed.trim()!=='')return 1;
   const child=run(process.execPath,['--experimental-strip-types',fixture,'--desktop-fixture',caseId],{
    timeout:90000,env:{...process.env,WEAVESPACE_AUTH04B2_DESKTOP_FIXTURE:'1'},
   });
   let row=evidenceRow(caseId,child,false);
   if(row.status==='not-observed'){
    const answer=await prompt.question('你是否亲眼观察到提示中的行为？输入 y 确认，其余记为未通过：');
    row=evidenceRow(caseId,child,answer.trim()==='y');
   }
   record.cases.push(row);save();
   if(row.status!=='operator-observed'){
    console.error('未通过：'+caseId+'（'+row.status+'）；后续用例未运行。');
    return 1;
   }
  }
  record.status='operator-completed';record.finishedUtc=new Date().toISOString();save();
  console.log('已记录七项真人观察，待复核。');
  return 0;
 }finally{prompt.close();}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [, ,flag,sha,...rest]=process.argv;
 if(process.platform!=='win32'||process.arch!=='x64'||process.env.CI||!process.stdin.isTTY||!process.stdout.isTTY||
    flag!=='--desktop-evaluation'||!fullSHA.test(sha??'')||rest.length){
  console.error('仅从专用 Windows x64 交互桌面运行，并提供已复核的完整提交 SHA。');
  process.exitCode=2;
 }else{
  try{process.exitCode=await safeRun(sha);}
  catch(error){console.error(error.message);process.exitCode=2;}
 }
}
