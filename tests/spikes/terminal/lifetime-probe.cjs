// Test-only independent comparison; no PTY, no production guard or user paths.
const fs=require('node:fs');
const {fork}=require('node:child_process');
const path=require('node:path');
const mode=process.argv[2];
function put(name,value){
  const f=path.join(process.cwd(),name);
  fs.writeFileSync(f+'.tmp',JSON.stringify(value));fs.renameSync(f+'.tmp',f);
}
if(mode==='child'){
  if(!process.connected)process.exit(1);
  process.once('disconnect',()=>process.exit(0));
  process.once('message',m=>{
    if(m?.kind!=='go'||Object.keys(m).length!==1)process.exit(2);
    put('probe-stall.json',{childPid:process.pid,enteredAt:Date.now(),stallMs:30000});
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000);
    put('probe-returned.json',{childPid:process.pid,returnedAt:Date.now()});
    process.exit(0);
  });
}else{
  if(!['lifetime-plain','lifetime-job'].includes(mode)||process.platform!=='win32')process.exit(2);
  // No timer/watchdog kills the child. Parent is externally killed by retained handle.
  const child=fork(__filename,['child'],{execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  let guard,guardMember=false;
  try{
    if(!child.pid)throw Error('child spawn failed');
    if(mode==='lifetime-job'){
      const {Job,supported}=require('@seydx/win-job');
      if(!supported)throw Error('native binding unavailable');
      guard=new Job({killOnClose:true,allowBreakaway:false});
      guard.assign(child.pid);
      guardMember=guard.pids().includes(child.pid);
      if(!guardMember||guard.pids().includes(process.pid))throw Error('guard membership mismatch');
    }
    put('probe-ready.json',{mode,parentPid:process.pid,childPid:child.pid,guardMember});
    child.send({kind:'go'});
    // Keep guard reachable and parent live until external hard kill.
    setInterval(()=>{if(guard)void guard;},1000);
    child.on('error',()=>process.exit(1));
  }catch(e){try{child.kill();guard?.close();}catch{};throw e;}
}
