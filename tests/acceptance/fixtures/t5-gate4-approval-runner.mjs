// T5 gate 4 operator acceptance: real local approval dialogs and parent-prompt
// contention, observed step by step on an interactive Windows desktop. No UI automation.
import {spawn,spawnSync,fork} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {release as osRelease} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {attachAiModeTerminal} from '../../../../tools/dev/ai-mode-terminal.mjs';

const repo=fileURLToPath(new URL('../../../',import.meta.url));
const approvalChild=fileURLToPath(new URL('./t5-gate4-approval-child.mjs',import.meta.url));
const parentChild=fileURLToPath(new URL('../../spikes/terminal/security/parent-ipc-child-fixture.mjs',import.meta.url));
const arg=name=>{const hit=process.argv.find(value=>value.startsWith('--'+name+'='));return hit?hit.slice(name.length+3):undefined;};
const evidenceDir=arg('evidence');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

if(!evidenceDir||!isAbsolute(evidenceDir)){console.error('usage: --evidence=<absolute dir>');process.exit(2);}
mkdirSync(evidenceDir,{recursive:true});
if(process.env.CI||process.env.GITHUB_ACTIONS){console.error('T5 gate 4 refuses CI');process.exit(2);}
if(process.platform!=='win32'||process.arch!=='x64'){console.error('Windows x64 only');process.exit(2);}
const build=Number((/^10\.0\.(\d+)/.exec(osRelease())??[])[1]??0);
if(build<26100){console.error('Windows 11 x64 build >= 26100 required; found '+build);process.exit(2);}
const desktop=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command','if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -le 0) { exit 2 }; [Console]::Write([Environment]::OSVersion.Version.Build)'],
  {encoding:'utf8',timeout:15000,windowsHide:true});
if(desktop.status!==0||!/^\d{4,6}$/.test((desktop.stdout??'').trim())){
  console.error('T5 gate 4 requires an interactive desktop session');process.exit(2);
}
let commit=process.env.T5_GATE4_COMMIT??null;
if(!commit&&existsSync(join(repo,'t5-gate4-manifest.json'))){
  try{commit=JSON.parse(readFileSync(join(repo,'t5-gate4-manifest.json'),'utf8')).commit;}catch{/* recorded as null */}
}

const evidence={kind:'T5 gate 4 local approval and parent prompt acceptance',commit,windowsBuild:Number((desktop.stdout??'').trim()),
  nodeVersion:process.version,startedUtc:new Date().toISOString(),status:'incomplete',cases:[]};
const destination=join(evidenceDir,'gate4-approval-evidence.json');
const save=()=>writeFileSync(destination,JSON.stringify(evidence,null,2)+'\n');

function runApprovalChild({label,project},timeoutMs=100000){
  return new Promise(resolve=>{
    const child=spawn(process.execPath,['--experimental-strip-types',approvalChild,'--label='+label,'--project='+project],
      {cwd:repo,stdio:['ignore','pipe','pipe'],windowsHide:true});
    let stdout='',stderr='';
    const timer=setTimeout(()=>{try{child.kill();}catch{/* already gone */}},timeoutMs);
    child.stdout.on('data',chunk=>{stdout=(stdout+chunk).slice(-65536);});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-8192);});
    child.once('close',(code,signal)=>{
      clearTimeout(timer);
      let result=null;
      for(const line of stdout.split(/\r?\n/)){
        if(line.startsWith('GATE4_CHILD_RESULT ')){
          try{result=JSON.parse(line.slice('GATE4_CHILD_RESULT '.length));}catch{/* invalid result */}
        }
      }
      resolve({code,signal,result,stderr:stderr.slice(0,4000)});
    });
  });
}

function startParentPrompt(dir,tag){
  const out=join(dir,'parent-out-'+tag+'.json');
  const child=fork(parentChild,['approve-after-junk',out],{execArgv:['--experimental-strip-types'],
    stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  const lines=[];
  const broker=attachAiModeTerminal(child,line=>{lines.push(line);console.log('[父提示] '+line);});
  const exited=new Promise(resolve=>{
    child.once('error',()=>resolve({code:null,signal:null}));
    child.once('exit',(code,signal)=>resolve({code,signal}));
  });
  return {child,broker,lines,exited,out};
}
async function waitForCode(prompt){
  const end=Date.now()+15000;
  while(Date.now()<end&&!prompt.lines.some(line=>/\bTRUST [A-F0-9]{8}\b/.test(line)))await wait(30);
  const line=prompt.lines.find(value=>/\bTRUST [A-F0-9]{8}\b/.test(value));
  if(!line)throw Error('父提示未打印 TRUST 码');
  return line.match(/\bTRUST ([A-F0-9]{8})\b/)[1];
}
async function waitOutcome(prompt,ms=15000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    if(existsSync(prompt.out)){
      try{return JSON.parse(readFileSync(prompt.out,'utf8'));}catch{/* half-written, retry */}
    }
    await wait(30);
  }
  throw Error('父提示子进程未写出结果');
}
async function stopParent(prompt){
  try{prompt.broker.close();}catch{/* already closed */}
  try{if(prompt.child.connected)prompt.child.kill();}catch{/* already exited */}
  await Promise.race([prompt.exited,wait(2000)]);
}

const prompt=createInterface({input:process.stdin,output:process.stdout});
const ask=text=>prompt.question(text).catch(()=>'');
let aborted=false;

function pushCase(id,title,result,row){
  const entry={case:id,title,result,status:row.status,...(row.note?{note:row.note}:{})};
  evidence.cases.push(entry);save();
  const label={ 'operator-observed':'通过（operator-observed）', 'not-observed':'未确认（not-observed）',
    'unexpected-result':'结果不符（unexpected-result）', 'fixture-failed':'夹具失败（fixture-failed）' }[entry.status]??entry.status;
  console.log('用例结果：'+id+' → '+label);
  return entry.status==='operator-observed';
}

async function simpleCase(id,title,instruction,expect,timeoutMs=90000){
  const proceed=await ask('\n['+id+'] '+instruction+'\n准备好后按 Enter 让弹窗出现（输入 q 中止）：');
  if(proceed.trim()==='q'){aborted=true;return false;}
  console.log('弹窗即将出现，请按提示操作……');
  const child=await runApprovalChild({label:id,project:'project-gate4'},timeoutMs);
  console.log('检测结果：'+JSON.stringify(child.result??{code:child.code,signal:child.signal,stderr:child.stderr}));
  if(child.code!==0||!child.result){pushCase(id,title,child.result,{status:'fixture-failed',note:child.stderr});return false;}
  if(!expect(child.result)){pushCase(id,title,child.result,{status:'unexpected-result'});return false;}
  const confirm=await ask('你是否亲眼观察到上述预期？输入 y 确认，其余记为未通过：');
  return pushCase(id,title,child.result,{status:confirm.trim()==='y'?'operator-observed':'not-observed'});
}

async function parentPromptWhileDialog(dir){
  const proceed=await ask('\n[parent-prompt-while-dialog] 接下来会同时出现两样东西：控制台里的 AI TRUST REQUEST（含 `TRUST XXXXXXXX`）和终端执行授权弹窗。\n请先不要点击弹窗。准备好后按 Enter（输入 q 中止）：');
  if(proceed.trim()==='q'){aborted=true;return false;}
  const parent=startParentPrompt(dir,'contention-a');
  let childRun=null;
  try{
    const code=await waitForCode(parent);
    childRun=runApprovalChild({label:'contention-a',project:'project-contention-a'},90000);
    const line=await ask('\n请阅读上方 `TRUST '+code+'`，在控制台输入 `TRUST '+code+'` 后回车（不要先点弹窗）：\n> ');
    const accepted=parent.broker.line(line.trim());
    let parentOutcome=null;try{parentOutcome=await waitOutcome(parent);}catch{/* recorded as null */}
    const parentOk=accepted===true&&parentOutcome?.outcome===true;
    const confirm=await ask('AI 信任请求应已被批准，且终端弹窗应当仍然开着、没有被自动批准。请点击弹窗上的「取消」。\n点击完成后输入 y 确认你看到弹窗一直保持打开（其余记为未通过）：');
    const child=await childRun;childRun=null;
    const terminalOk=child.code===0&&child.result?.started===false;
    const result={parentAccepted:accepted,parentOutcome,terminal:child.result??{code:child.code,stderr:child.stderr}};
    if(child.code!==0||!child.result){pushCase('parent-prompt-while-dialog','父提示审批不自动批准/关闭终端弹窗',result,{status:'fixture-failed',note:child.stderr});return false;}
    if(!parentOk||!terminalOk){pushCase('parent-prompt-while-dialog','父提示审批不自动批准/关闭终端弹窗',result,{status:'unexpected-result'});return false;}
    return pushCase('parent-prompt-while-dialog','父提示审批不自动批准/关闭终端弹窗',result,
      {status:confirm.trim()==='y'?'operator-observed':'not-observed'});
  }finally{
    await stopParent(parent);
    if(childRun)await childRun;
  }
}

async function dialogWhileParentPrompt(dir){
  const proceed=await ask('\n[dialog-while-parent-prompt] 接下来会先出现终端执行授权弹窗，随后控制台又出现 AI TRUST REQUEST。\n请先点击弹窗上的「允许本次启动」；等弹窗关闭后回到控制台按提示输入 DENY。\n准备好后按 Enter（输入 q 中止）：');
  if(proceed.trim()==='q'){aborted=true;return false;}
  const childRun=runApprovalChild({label:'dialog-first',project:'project-contention-b'},90000);
  let parent=null;
  try{
    await wait(1200);
    parent=startParentPrompt(dir,'contention-b');
    await waitForCode(parent);
    console.log('\n请现在点击弹窗上的「允许本次启动」。');
    const child=await childRun;
    console.log('终端弹窗结果：'+JSON.stringify(child.result??{code:child.code,signal:child.signal,stderr:child.stderr}));
    const terminalOk=child.code===0&&child.result?.started===true&&child.result?.markerObserved===true&&child.result?.closeStatus==='released';
    const confirm=await ask('你是否亲眼看到弹窗关闭、且终端会话确实启动并已正常关闭？输入 y 确认：');
    const line=await ask('现在请回到控制台输入 `DENY` 后回车，拒绝仍在等待的 AI 信任请求：\n> ');
    const accepted=parent.broker.line(line.trim());
    let parentOutcome=null;try{parentOutcome=await waitOutcome(parent);}catch{/* recorded as null */}
    const parentOk=accepted===true&&parentOutcome?.outcome===false;
    const result={terminal:child.result??{code:child.code,stderr:child.stderr},parentAccepted:accepted,parentOutcome};
    if(child.code!==0||!child.result){pushCase('dialog-while-parent-prompt','终端弹窗审批不影响待定父提示',result,{status:'fixture-failed',note:child.stderr});return false;}
    if(!terminalOk||!parentOk){pushCase('dialog-while-parent-prompt','终端弹窗审批不影响待定父提示',result,{status:'unexpected-result'});return false;}
    return pushCase('dialog-while-parent-prompt','终端弹窗审批不影响待定父提示',result,
      {status:confirm.trim()==='y'?'operator-observed':'not-observed'});
  }finally{
    if(parent)await stopParent(parent);
    await childRun;
  }
}

async function crossHost(dir){
  const proceed=await ask('\n[cross-host-two-dialogs] 接下来会同时出现两个「终端执行授权」窗口（外观相同、互相遮挡，请拖动上层窗口，看窗口正文里的「项目：」）。\n请分别操作：\n  - 正文写「项目：project-alpha」的窗口 → 点击「允许本次启动」\n  - 正文写「项目：project-beta」的窗口 → 点击「取消」\n预期：project-alpha 的终端会话启动并释放；project-beta 不启动。\n准备好后按 Enter（输入 q 中止）：');
  if(proceed.trim()==='q'){aborted=true;return false;}
  console.log('两个独立子进程的弹窗即将出现……');
  const alphaRun=runApprovalChild({label:'cross-alpha',project:'project-alpha'},90000);
  await wait(250);
  const betaRun=runApprovalChild({label:'cross-beta',project:'project-beta'},90000);
  const [alpha,beta]=await Promise.all([alphaRun,betaRun]);
  console.log('project-alpha 结果：'+JSON.stringify(alpha.result??{code:alpha.code,stderr:alpha.stderr}));
  console.log('project-beta 结果：'+JSON.stringify(beta.result??{code:beta.code,stderr:beta.stderr}));
  const alphaOk=alpha.code===0&&alpha.result?.started===true&&alpha.result?.markerObserved===true&&alpha.result?.closeStatus==='released';
  const betaOk=beta.code===0&&beta.result?.started===false;
  const result={alpha:alpha.result??{code:alpha.code,stderr:alpha.stderr},beta:beta.result??{code:beta.code,stderr:beta.stderr}};
  if(alpha.code!==0||beta.code!==0||!alpha.result||!beta.result){pushCase('cross-host-two-dialogs','跨 Host 两弹窗并存且互不串扰',result,{status:'fixture-failed'});return false;}
  if(!alphaOk||!betaOk){pushCase('cross-host-two-dialogs','跨 Host 两弹窗并存且互不串扰',result,{status:'unexpected-result'});return false;}
  const confirm=await ask('你是否亲眼观察到：两个弹窗同时存在，且只有 project-alpha 的会话启动并释放、project-beta 未启动？输入 y 确认：');
  return pushCase('cross-host-two-dialogs','跨 Host 两弹窗并存且互不串扰',result,
    {status:confirm.trim()==='y'?'operator-observed':'not-observed'});
}

async function main(){
  console.log('=== WeaveSpace T5 门禁 4：本机终端审批与父 IPC 竞争人工验收 ===');
  console.log('固定提交：'+(commit??'未知')+' | Windows build '+evidence.windowsBuild+' | 请只在本机沙盒/专用测试账户运行');
  const optIn=(await ask('确认这是专用测试账户或虚拟机，输入 TEST-ONLY 开始：')).trim();
  if(optIn!=='TEST-ONLY'){console.log('未输入 TEST-ONLY，已退出。');evidence.status='opt-in-declined';save();return 2;}
  save();
  console.log('验收记录将写入：'+destination);
  const simple=[
    ['allow','允许本次启动（真实会话启动并释放）','弹窗出现后，点击「允许本次启动」。','预期：弹窗关闭，终端会话真实启动，控制台输出 WS-GATE4 标记，随后会话正常释放。',
      result=>result.started===true&&result.markerObserved===true&&result.closeStatus==='released',90000],
    ['default-enter','默认焦点为「取消」（按 Enter）','弹窗出现后，不要点击任何按钮，直接按键盘 Enter。','预期：默认焦点在「取消」，弹窗关闭，不启动会话。',
      result=>result.started===false,90000],
    ['cancel-button','点击「取消」','弹窗出现后，点击「取消」。','预期：弹窗关闭，不启动会话。',result=>result.started===false,90000],
    ['close-x','点击窗口右上角 ×','弹窗出现后，点击窗口右上角 × 关闭。','预期：弹窗关闭，不启动会话。',result=>result.started===false,90000],
    ['timeout','不操作等待约 60 秒超时','弹窗出现后不要做任何操作，等待约 60 秒让它自动关闭。','预期：弹窗自行消失，不启动会话。',
      result=>result.started===false&&result.dialogMs>=50000,110000]
  ];
  for(const [id,title,action,expect,check,timeoutMs] of simple){
    if(!await simpleCase(id,title,action+'\n'+expect,check,timeoutMs)){evidence.status='incomplete';save();prompt.close();return 1;}
    if(aborted){break;}
  }
  if(!aborted&&!await parentPromptWhileDialog(evidenceDir)){if(aborted){}else{evidence.status='incomplete';save();prompt.close();return 1;}}
  if(!aborted&&!await dialogWhileParentPrompt(evidenceDir)){if(!aborted){evidence.status='incomplete';save();prompt.close();return 1;}}
  if(!aborted&&!await crossHost(evidenceDir)){if(!aborted){evidence.status='incomplete';save();prompt.close();return 1;}}
  evidence.status=!aborted&&evidence.cases.length===8&&evidence.cases.every(entry=>entry.status==='operator-observed')
    ?'operator-completed':'incomplete';
  evidence.finishedUtc=new Date().toISOString();save();prompt.close();
  console.log('\n验收结束：'+evidence.status+' | 记录：'+destination);
  return evidence.status==='operator-completed'?0:1;
}

prompt.on('SIGINT',()=>{aborted=true;prompt.close();});
try{
  const code=await main();
  process.exitCode=code;
}catch(error){
  console.error('T5 门禁 4 验收脚本异常：'+String(error?.stack??error));
  evidence.status='runner-error';evidence.error=String(error?.message??error);save();prompt.close();
  process.exitCode=1;
}
