const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {Job,supported}=require('@seydx/win-job');
const [mode,dir]=process.argv.slice(2);
const workerPath=path.join(__dirname,'worker.cjs');
const workerReport=path.join(dir,'worker.json');
const readyPath=path.join(dir,'ready.json');
const resultPath=path.join(dir,'result.json');
const signalPath=path.join(dir,'kill-worker.signal');
const keys=['SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PUBLIC','USERDOMAIN','LOGONSERVER','SESSIONNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS'];
const env=Object.fromEntries(keys.filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
env.TERM='xterm-256color';
const write=(file,value)=>{fs.writeFileSync(file+'.tmp',JSON.stringify(value,null,2));fs.renameSync(file+'.tmp',file)};
const alive=pid=>{try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}};
async function waitReport(worker,job){
  const end=Date.now()+30000;
  while(Date.now()<end){
    if(fs.existsSync(workerReport)){
      const r=JSON.parse(fs.readFileSync(workerReport,'utf8'));
      if(r.phase==='session-ready'&&!fs.existsSync(path.join(dir,'session.go'))){
        // Shared 01A worker waits for the supervisor to confirm shell membership.
        const pids=job.pids();
        if(!pids.includes(worker.pid)||!pids.includes(r.shellPid))throw new Error('shell not owned before admission');
        fs.writeFileSync(path.join(dir,'session.go'),'GO');
      }
      if(r.phase==='tree-ready')return r;
      if(r.phase==='failed')throw new Error(r.error||'worker failed');
    }
    if(worker.exitCode!==null||worker.signalCode!==null)throw new Error('PTY worker exited before tree-ready');
    await delay(50);
  }
  throw new Error('PTY worker tree-ready timeout');
}
async function waitGone(pids,ms=10000){
  const end=Date.now()+ms;
  while(Date.now()<end){
    const left=pids.filter(alive);
    if(!left.length)return [];
    await delay(50);
  }
  return pids.filter(alive);
}
(async()=>{
  if(mode!=='host-crash'&&mode!=='worker-crash')throw new Error('unknown owner mode');
  if(process.platform!=='win32'||!supported)throw new Error('native Windows Job Object binding unavailable');
  fs.mkdirSync(dir,{recursive:true});
  const job=new Job({killOnClose:true,allowBreakaway:false});
  let jobOpen=true;
  let worker;
  try{
    worker=spawn(process.execPath,[workerPath,'tree',workerReport],{cwd:dir,env,stdio:['pipe','ignore','inherit'],windowsHide:true});
    if(!worker.pid)throw new Error('PTY worker did not receive a PID');
    // Worker blocks on stdin until the Host assigns it to the Job Object.
    job.assign(worker.pid);
    worker.stdin.write('GO\n');worker.stdin.end();
    const tree=await waitReport(worker,job);
    const pids=job.pids();
    const required=[worker.pid,tree.shellPid,tree.childPid];
    const missing=required.filter(pid=>!pids.includes(pid));
    if(missing.length)throw new Error('Job Object missed expected processes: '+missing.join(','));
    if(pids.includes(process.pid))throw new Error('Host was accidentally assigned to its own session Job');
    write(readyPath,{mode,ownerPid:process.pid,workerPid:worker.pid,shellPid:tree.shellPid,descendantPid:tree.childPid,jobPids:pids,workerPhase:tree.phase});
    if(mode==='host-crash'){
      // Outer test process forcibly terminates this Node Host. The OS must close
      // the non-inherited Job handle and reap its worker + all descendants.
      await new Promise(()=>{});
    }
    const end=Date.now()+30000;
    while(!fs.existsSync(signalPath)&&Date.now()<end)await delay(50);
    if(!fs.existsSync(signalPath))throw new Error('worker-crash signal timeout');
    worker.kill();
    const [code,signal]=await once(worker,'exit');
    const beforeClose=job.pids();
    const shellAliveBeforeClose=alive(tree.shellPid);
    const descendantAliveBeforeClose=alive(tree.childPid);
    job.close();jobOpen=false;
    const survivors=await waitGone(beforeClose);
    write(resultPath,{mode,workerExitCode:code,workerSignal:signal,shellAliveBeforeClose,descendantAliveBeforeClose,pidsBeforeClose:beforeClose,survivorsAfterClose:survivors});
    if(survivors.length)throw new Error('processes survived explicit Job.close(): '+survivors.join(','));
    process.exit(0);
  }catch(e){
    write(resultPath,{mode,error:String(e.stack||e),workerPid:worker?.pid||null});
    if(jobOpen){try{job.close()}catch{}}
    process.exit(1);
  }
})().catch(e=>{write(resultPath,{mode,error:String(e.stack||e)});process.exit(1)});
