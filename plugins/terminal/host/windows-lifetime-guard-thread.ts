import {parentPort,workerData} from 'node:worker_threads';
import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {currentWindowsLaunchSupport} from './windows-launch-support.ts';

interface NativeJob {
  assign(pid:number):void;
  pids():number[];
  terminate(code:number):void;
  close():void;
}
const port=parentPort;
const cfg=exactData(workerData,['pid','jobModuleEntry','deadlineMs']);
const require=createRequire(import.meta.url);
let job:NativeJob|undefined,closeAttempted=false,closing=false;
function closeNative():void {
  if(!job||closeAttempted)return;
  closeAttempted=true;
  job.close(); // underlying binding consumes the handle before CloseHandle; never retry
}
function finish(kind:'released'|'failed'):void {
  try{port?.postMessage({kind});}finally{port?.close();}
}
async function cleanup(eligible:boolean):Promise<void> {
  if(closing)return;
  closing=true;
  let proved=eligible;
  try {
    if(job){
      const end=Date.now()+(typeof cfg?.deadlineMs==='number'?cfg.deadlineMs:5000);
      if(job.pids().length!==0)job.terminate(1);
      while(job.pids().length!==0){
        if(Date.now()>=end)throw Error('Outer Job not empty');
        await delay(20);
      }
      closeNative();
    }else proved=false;
  }catch{
    proved=false;
    try{closeNative();}catch{/* owner process exit remains final OS fallback */}
  }
  finish(proved?'released':'failed');
}
if(!port||!cfg||!currentWindowsLaunchSupport().supported||
  typeof cfg.pid!=='number'||!Number.isSafeInteger(cfg.pid)||cfg.pid<=0||cfg.pid===process.pid||
  typeof cfg.jobModuleEntry!=='string'||!isAbsolute(cfg.jobModuleEntry)||
  typeof cfg.deadlineMs!=='number'||!Number.isSafeInteger(cfg.deadlineMs)||cfg.deadlineMs<100||cfg.deadlineMs>60000){
  finish('failed');
}else{
  port.on('message',raw=>{
    const m=exactData(raw,['kind']);
    void cleanup(m?.kind==='close').catch(()=>finish('failed'));
  });
  try{
    const binding=require(cfg.jobModuleEntry) as {supported?:boolean;Job?:new(o:{killOnClose:boolean;allowBreakaway:boolean})=>NativeJob};
    if(binding.supported!==true||typeof binding.Job!=='function')throw Error('Native guard unavailable');
    job=new binding.Job({killOnClose:true,allowBreakaway:false});
    job.assign(cfg.pid);
    const members=job.pids();
    // The retained owner is inert and cannot have launched descendants yet.
    if(members.length!==1||members[0]!==cfg.pid)throw Error('Outer Job membership mismatch');
    port.postMessage({kind:'guarded'});
  }catch{void cleanup(false).catch(()=>finish('failed'));}
}
