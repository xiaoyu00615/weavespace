import {fork, type ChildProcess} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {connectChannel, type TerminalChannel} from '../../../packages/terminal-channel/index.ts';
import {decodeChannelEnvironment, decodeOwnerConfig, decodeOwnerHandle, ownerEnvironment, ownerMessage,
  readOwnerMessage, TERMINAL_CHANNEL_ENV,
  type OwnerConfig, type OwnerKind} from './windows-owner-protocol.ts';
import type {TerminalSessionHandle} from './session-registry.ts';
import {ptyEnvelope,readPtyEnvelope,toWorker} from './pty-wire.ts';
import {currentWindowsLaunchSupport} from './windows-launch-support.ts';

interface NativeJob {
  assign(pid:number):void;
  terminate(code:number):void;
  pids():number[];
  close():void;
}
const require = createRequire(import.meta.url);
let identity: TerminalSessionHandle | undefined, config: OwnerConfig | undefined;
let channel: TerminalChannel | undefined;
let job: NativeJob | undefined, worker: ChildProcess | undefined;
let workerExit: Promise<void> | undefined, exitObserved=false, assigned=false;
let ready=false, closing=false, closeAttempted=false, nativeCreationFailed=false, shellVerified=false;

function sendMessage(message: unknown): boolean {
  if (!channel) return false;
  try { return channel.send(message) === true; }
  catch { return false; }
}
function send(kind: OwnerKind): Promise<void> {
  return new Promise((resolve,reject)=>{
    if (!identity || !channel || !sendMessage(ownerMessage(identity,kind))) {
      reject(Error('Private owner channel closed'));return;
    }
    resolve();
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
  // The Host requires both this report (actually flushed to the private pipe)
  // and successful owner process exit.
  if (proved) {try {await send('released'); await channel?.flush(2000);} catch {proved=false;}}
  process.exit(proved?0:1);
}
function stop(kind?:'exited'|'fault'): void {
  if (closing) return;
  closing=true;
  if(kind) notify(kind);
  void cleanup().catch(()=>process.exit(1));
}
function start(): void {
  if (!config || !identity || closing || !channel) {stop('fault');return;}
  if (!currentWindowsLaunchSupport().supported) {stop('fault');return;}
  try {
    const binding = require(config.jobModuleEntry) as {supported?:boolean;Job?:new(options:{killOnClose:boolean;allowBreakaway:boolean})=>NativeJob};
    if (binding.supported!==true || typeof binding.Job!=='function') {stop('fault');return;}
    nativeCreationFailed=true;
    job=new binding.Job({killOnClose:true,allowBreakaway:false});
    nativeCreationFailed=false;
    worker=fork(config.workerEntry,[...config.workerArgs],{execArgv:config.pty?['--experimental-strip-types']:[],env:ownerEnvironment(config.pty),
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
      try {
        if(!assigned||!worker?.pid||!identity){stop('fault');return;}
        const frame=config?.pty&&readPtyEnvelope(raw,identity);
        if(frame){
          if(!ready||toWorker(frame)||!channel){stop('fault');return;}
          if(!sendMessage(ptyEnvelope(identity,frame)))stop('fault');
          return;
        }
        const shell=exactData(raw,['kind','pid']);
        if(config?.pty&&!shellVerified&&!ready&&shell?.kind==='shell'&&
            typeof shell.pid==='number'&&Number.isSafeInteger(shell.pid)&&shell.pid>0&&shell.pid!==worker.pid){
          const members=job?.pids()??[];
          if(!members.includes(worker.pid)||!members.includes(shell.pid)||members.includes(process.pid)){stop('fault');return;}
          shellVerified=true;
          worker.send({kind:'admit'},err=>{if(err)stop('fault');});
          return;
        }
        const m=exactData(raw,['kind']);
        if(ready||m?.kind!=='ready'||(config?.pty&&!shellVerified)||!job?.pids().includes(worker.pid)){stop('fault');return;}
        ready=true;
        void send('ready').catch(()=>stop('fault'));
      } catch {stop('fault');}
    });
    if(!worker.pid) {stop('fault');return;}
    job.assign(worker.pid);assigned=true;
    const members=job.pids();
    if(!members.includes(worker.pid)||members.includes(process.pid)) {stop('fault');return;}
    worker.send(config.pty?{kind:'go',identity}:{kind:'go'},error=>{if(error)stop('fault');});
  } catch {stop('fault');}
}
function dispatch(raw: unknown): void {
  if(closing)return;
  if(!identity) {
    const m=exactData(raw,['kind','identity','config']);
    identity=decodeOwnerHandle(m?.identity)??undefined;
    config=decodeOwnerConfig(m?.config)??undefined;
    if(m?.kind!=='init'||!identity||!config){stop('fault');return;}
    start();
  } else if(readOwnerMessage(raw,identity)==='close') stop();
  else {
    const frame=config?.pty&&readPtyEnvelope(raw,identity);
    if(!frame||!ready||!toWorker(frame)||!worker?.connected){stop('fault');return;}
    try {if(!worker.send(ptyEnvelope(identity,frame),err=>{if(err)stop('fault');}))stop('fault');}
    catch {stop('fault');}
  }
}
async function boot(): Promise<void> {
  try {
    const spec = decodeChannelEnvironment(process.env[TERMINAL_CHANNEL_ENV]);
    if (!spec) process.exit(1);
    let opened: TerminalChannel;
    try { opened = await connectChannel({path:spec.pipe, token:spec.token}); }
    catch { process.exit(1); }
    if (channel) { try { opened.close(); } catch { /* closed */ } process.exit(1); }
    channel = opened;
    opened.onMessage(dispatch);
    opened.onFault(() => { if (!closing) stop('fault'); });
  } catch {
    process.exit(1);
  }
}
void boot();
