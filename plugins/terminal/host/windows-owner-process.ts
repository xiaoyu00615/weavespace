import {fork, type ChildProcess} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {decodeOwnerConfig, decodeOwnerHandle, ownerEnvironment, ownerMessage, readOwnerMessage,
  type OwnerConfig, type OwnerKind} from './windows-owner-protocol.ts';
import type {TerminalSessionHandle} from './session-registry.ts';

interface NativeJob {
  assign(pid:number):void;
  terminate(code:number):void;
  pids():number[];
  close():void;
}
const require = createRequire(import.meta.url);
let identity: TerminalSessionHandle | undefined, config: OwnerConfig | undefined;
let job: NativeJob | undefined, worker: ChildProcess | undefined;
let workerExit: Promise<void> | undefined, exitObserved=false, assigned=false;
let ready=false, closing=false, closeAttempted=false, nativeCreationFailed=false;

function send(kind: OwnerKind): Promise<void> {
  return new Promise((resolve,reject)=>{
    if (!identity || !process.connected || !process.send) {reject(Error('Private owner channel closed'));return;}
    try {process.send(ownerMessage(identity,kind),error=>error?reject(error):resolve());}
    catch (error) {reject(error);}
  });
}
function notify(kind:'exited'|'fault'): void {void send(kind).catch(()=>{});}
function closeJob(): void {
  if (!job || closeAttempted) return;
  closeAttempted=true;
  job.close(); // consumed even on native failure; never retry
}
async function cleanup(): Promise<void> {
  const end = Date.now()+(config?.cleanupMs??5000);
  let proved=!nativeCreationFailed;
  try {
    if (job) job.terminate(1);
    // A worker that never joined the Job must not survive partial acquisition.
    // The actual ChildProcess object is retained; no external PID is accepted.
    if (worker && !assigned && !exitObserved) worker.kill();
    while (worker && !exitObserved && Date.now()<end) await delay(20);
    if (worker && !exitObserved) throw Error('Worker exit unconfirmed');
    if (workerExit) await workerExit;
    if (job) {
      while (job.pids().length!==0) {
        if (Date.now()>=end) throw Error('Owned Job not empty');
        await delay(20);
      }
      closeJob();
    }
  } catch {
    proved=false;
    try {closeJob();} catch {/* no retry; OS will close at owner exit */}
    if (worker && !assigned && !exitObserved) {try {worker.kill();} catch {}}
  }
  // The Host requires both this report and actual successful owner process exit.
  if (proved) {try {await send('released');} catch {proved=false;}}
  process.exit(proved?0:1);
}
function stop(kind?:'exited'|'fault'): void {
  if (closing) return;
  closing=true;
  if(kind) notify(kind);
  void cleanup().catch(()=>process.exit(1));
}
function start(): void {
  if (!config || !identity || closing || !process.connected) {stop('fault');return;}
  if (process.platform!=='win32' || process.arch!=='x64') {stop('fault');return;}
  try {
    const binding = require(config.jobModuleEntry) as {supported?:boolean;Job?:new(options:{killOnClose:boolean;allowBreakaway:boolean})=>NativeJob};
    if (binding.supported!==true || typeof binding.Job!=='function') {stop('fault');return;}
    nativeCreationFailed=true;
    job=new binding.Job({killOnClose:true,allowBreakaway:false});
    nativeCreationFailed=false;
    worker=fork(config.workerEntry,[...config.workerArgs],{execArgv:[],env:ownerEnvironment(),
      stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
    workerExit=new Promise(resolve=>{
      worker!.once('exit',(code,signal)=>{
        exitObserved=true;resolve();
        if(!closing) stop(ready&&code===0&&signal===null?'exited':'fault');
      });
    });
    worker.once('error',()=>stop('fault'));
    worker.once('disconnect',()=>{
      // A natural exit emits disconnect before exit; let exit classify it.
      // A disconnected but live worker cannot remain admitted.
      setTimeout(()=>{if(!closing&&!exitObserved)stop('fault');},100);
    });
    worker.on('message',raw=>{
      if(closing)return;
      const m=exactData(raw,['kind']);
      if(!assigned || ready || m?.kind!=='ready') {stop('fault');return;}
      if(!worker?.pid || !job?.pids().includes(worker.pid)) {stop('fault');return;}
      ready=true;
      void send('ready').catch(()=>stop('fault'));
    });
    if(!worker.pid) {stop('fault');return;}
    job.assign(worker.pid);assigned=true;
    const members=job.pids();
    if(!members.includes(worker.pid)||members.includes(process.pid)) {stop('fault');return;}
    worker.send({kind:'go'},error=>{if(error)stop('fault');});
  } catch {stop('fault');}
}
process.once('disconnect',()=>stop());
process.on('message',raw=>{
  if(closing)return;
  if(!identity) {
    const m=exactData(raw,['kind','identity','config']);
    identity=decodeOwnerHandle(m?.identity)??undefined;
    config=decodeOwnerConfig(m?.config)??undefined;
    if(m?.kind!=='init'||!identity||!config){stop('fault');return;}
    start();
  } else if(readOwnerMessage(raw,identity)==='close') stop();
  else stop('fault');
});
if(!process.connected)process.exit(1);
