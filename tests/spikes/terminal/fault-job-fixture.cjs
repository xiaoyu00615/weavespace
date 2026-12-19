// Test-only fault injection. Real Job binding, real owned fixture tree.
const fs=require('node:fs');
const path=require('node:path');
const {Job:NativeJob,supported}=require('@seydx/win-job');
const mode=fs.readFileSync(path.join(process.cwd(),'fault-mode.txt'),'utf8');
if(!['blocked-close','blocked-host-crash','close-proof-failure'].includes(mode))throw Error('invalid fixture fault');
function evidence(kind){
  const file=path.join(process.cwd(),'native-fault.json');
  fs.writeFileSync(file+'.tmp',JSON.stringify({mode,kind,ownerPid:process.pid,enteredAt:Date.now(),...(kind==='terminate-block'?{stallMs:60000}:{})}));
  fs.renameSync(file+'.tmp',file);
}
class Job {
  constructor(options){this.native=new NativeJob(options);}
  assign(pid){return this.native.assign(pid);}
  pids(){return this.native.pids();}
  terminate(code){
    if(mode==='blocked-close'||mode==='blocked-host-crash'){
      evidence('terminate-block');
      // Finite synchronous stall emulates a native call that cannot dispatch JS.
      // Test runner retains exact handles and cleans them on any failed assertion.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000);
      fs.writeFileSync(path.join(process.cwd(),'stall-returned.json'),JSON.stringify({ownerPid:process.pid,returnedAt:Date.now()}));
    }
    return this.native.terminate(code);
  }
  close(){
    this.native.close();
    if(mode==='close-proof-failure'){
      evidence('close-proof-failure');
      throw Error('fixture lost close proof after native close');
    }
  }
}
module.exports={Job,supported};
