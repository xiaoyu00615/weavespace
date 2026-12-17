import {isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {createWindowsOwnerAdapter} from './windows-owner.ts';
import {createPtyHostPort} from './pty-host-port.ts';
import type {TerminalSessionHandle} from './session-registry.ts';
import type {WorkerContext} from './worker-lifecycle.ts';

const workerEntry=fileURLToPath(new URL('./windows-pty-worker.ts',import.meta.url));
function pathValue(raw:unknown):raw is string {
  return typeof raw==='string'&&raw.length>0&&raw.length<=1024&&isAbsolute(raw)&&!raw.includes('\0');
}
/** Internal test/candidate composition, never directly exposed to renderer requests. */
export function createWindowsPtyAdapter(raw:unknown) {
  const cfg=exactData(raw,['ptyModuleEntry','jobModuleEntry','cwd','profileId','startupMs','cleanupMs','guard']);
  if(!cfg||!pathValue(cfg.ptyModuleEntry)||!pathValue(cfg.jobModuleEntry)||!pathValue(cfg.cwd)||
    (cfg.profileId!=='cmd'&&cfg.profileId!=='windows-powershell-5.1'))throw Error('Invalid PTY configuration');
  const ports=new WeakMap<object,ReturnType<typeof createPtyHostPort>>();
  const acquireOwner=createWindowsOwnerAdapter({
    workerEntry,workerArgs:[cfg.ptyModuleEntry,cfg.cwd,cfg.profileId],jobModuleEntry:cfg.jobModuleEntry,
    startupMs:cfg.startupMs,cleanupMs:cfg.cleanupMs,pty:true
  },cfg.guard,(handle,context,send)=>{
    const port=createPtyHostPort(context,send);
    ports.set(handle,port);return port;
  });
  function port(handle:unknown){return handle&&typeof handle==='object'?ports.get(handle):undefined;}
  return Object.freeze({
    acquire:(handle:TerminalSessionHandle,context:WorkerContext)=>acquireOwner(handle,context),
    write:(handle:unknown,text:unknown)=>port(handle)?.write(text)??false,
    resize:(handle:unknown,cols:unknown,rows:unknown)=>port(handle)?.resize(cols,rows)??false,
    interrupt:(handle:unknown)=>port(handle)?.interrupt()??false,
    drainOutput:(handle:unknown)=>port(handle)?.drain()??null
  });
}
