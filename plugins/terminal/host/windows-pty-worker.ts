import {createRequire} from 'node:module';
import {join,isAbsolute} from 'node:path';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {connectChannel, type TerminalChannel} from '../../../packages/terminal-channel/index.ts';
import {decodeChannelEnvironment,decodeOwnerHandle,ownerEnvironment,TERMINAL_CHANNEL_ENV}
  from './windows-owner-protocol.ts';
import {PTY_CREDITS,PTY_OUTPUT_BYTES,ptyEnvelope,readPtyEnvelope,toWorker,type PtyFrame} from './pty-wire.ts';
import type {TerminalSessionHandle} from './session-registry.ts';
import {currentWindowsLaunchSupport} from './windows-launch-support.ts';

interface Pty {
  pid:number;write(data:string):void;resize(cols:number,rows:number):void;
  pause():void;resume():void;
  onData(fn:(data:string)=>void):{dispose():void};
  onExit(fn:(event:{exitCode:number})=>void):{dispose():void};
}
const [moduleEntry,cwd,profile]=process.argv.slice(2);
const require=createRequire(import.meta.url);
let identity:TerminalSessionHandle|undefined, terminal:Pty|undefined, admitted=false, ended=false, announced=false;
let channel:TerminalChannel|undefined;
let nextInput=1,nextOutput=1,nextAck=1,bytes=0,paused=false;
const queued:string[]=[],inflight=new Map<number,number>();
const PTY_OUTPUT_HIGH_WATER=PTY_OUTPUT_BYTES/2,PTY_OUTPUT_LOW_WATER=PTY_OUTPUT_BYTES/4;
function fail():never {ended=true;try{channel?.close();}catch{/* closed */}process.exit(1);}
function pausePty():void {
  if(paused||ended||!terminal)return;
  paused=true;
  try{terminal.pause();}catch{fail();}
}
function resumePty():void {
  if(!paused||ended||!terminal)return;
  paused=false;
  try{terminal.resume();}catch{fail();}
}
function send(raw:unknown):void {
  if(!channel||ended)fail();
  try {if(!channel.send(raw))fail();}
  catch {fail();}
}
function sendFrame(frame:PtyFrame):void {if(!identity)fail();send(ptyEnvelope(identity,frame));}
function flush():void {
  while(admitted&&!ended&&queued.length&&inflight.size<PTY_CREDITS){
    const text=queued.shift()!;
    if(!Number.isSafeInteger(nextOutput))fail();
    const seq=nextOutput++;
    inflight.set(seq,Buffer.byteLength(text,'utf8'));
    sendFrame({kind:'output',seq,text});
  }
}
function data(text:string):void {
  if(ended||!text)return;
  const added=Buffer.byteLength(text,'utf8');
  if(added+bytes>PTY_OUTPUT_BYTES)fail();
  // <=1024 UTF-16 units / <=4096 UTF-8 bytes; avoid splitting surrogate pairs.
  for(let at=0;at<text.length;){
    let end=Math.min(at+1024,text.length);
    const c=text.charCodeAt(end-1);
    if(end<text.length&&c>=0xd800&&c<=0xdbff)end--;
    queued.push(text.slice(at,end));at=end;
  }
  bytes+=added;
  // Apply PTY backpressure before the bounded transport is exhausted; unacked output never grows past the cap.
  if(bytes>=PTY_OUTPUT_HIGH_WATER)pausePty();
  if(!announced&&terminal){announced=true;send({kind:'shell',pid:terminal.pid});}
  flush();
}
function launch():void {
  const system=process.env.SystemRoot;
  if(!currentWindowsLaunchSupport().supported||!system||!isAbsolute(system)||
    !moduleEntry||!isAbsolute(moduleEntry)||!cwd||!isAbsolute(cwd)||
    (profile!=='cmd'&&profile!=='windows-powershell-5.1'))fail();
  const exe=profile==='cmd'?join(system,'System32','cmd.exe'):
    join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const args=profile==='cmd'?['/D','/Q']:['-NoLogo','-NoProfile'];
  const pty=require(moduleEntry) as {spawn:(exe:string,args:string[],options:object)=>Pty};
  terminal=pty.spawn(exe,args,{name:'xterm-256color',cols:80,rows:24,cwd,
    env:{...ownerEnvironment(true),TERM:'xterm-256color'},useConpty:true,useConptyDll:false});
  terminal.onData(data);
  terminal.onExit(e=>{
    ended=true;admitted=false;paused=false;queued.length=0;inflight.clear();
    // PTY exit is a notification; the owner separately proves Job cleanup.
    const code=e.exitCode===0?0:1, finish=()=>process.exit(code);
    if(channel)channel.flush(2000).then(finish,finish);else finish();
  });
}
function handleMessage(raw:unknown):void {
  if(ended)return;
  try {
    if(!identity){
      const m=exactData(raw,['kind','identity']);
      const h=decodeOwnerHandle(m?.identity);
      if(m?.kind!=='go'||!h)fail();
      identity=h;launch();return;
    }
    const m=exactData(raw,['kind']);
    if(!admitted&&announced&&m?.kind==='admit'){
      admitted=true;send({kind:'ready'});flush();return;
    }
    const frame=readPtyEnvelope(raw,identity);
    if(!admitted||!terminal||!frame||!toWorker(frame))fail();
    if(frame.kind==='outputAck'){
      const n=inflight.get(frame.seq);
      if(n===undefined||frame.seq!==nextAck)fail();
      nextAck++;inflight.delete(frame.seq);bytes-=n;flush();
      if(bytes<=PTY_OUTPUT_LOW_WATER)resumePty();
      return;
    }
    if(frame.seq!==nextInput++)fail();
    if(frame.kind==='write')terminal.write(frame.text);
    else if(frame.kind==='resize')terminal.resize(frame.cols,frame.rows);
    else if(frame.kind==='interrupt')terminal.write('\x03');
    else fail();
    sendFrame({kind:'inputAck',seq:frame.seq});
  } catch {fail();}
}
async function boot():Promise<void> {
  try {
    const spec=decodeChannelEnvironment(process.env[TERMINAL_CHANNEL_ENV]);
    if(!spec)process.exit(1);
    let opened:TerminalChannel;
    try {opened=await connectChannel({path:spec.pipe,token:spec.token});}
    catch {process.exit(1);}
    if(channel){try{opened.close();}catch{/* closed */}process.exit(1);}
    channel=opened;
    opened.onMessage(handleMessage);
    opened.onFault(()=>{ended=true;try{channel?.close();}catch{/* closed */}process.exit(1);});
  } catch {process.exit(1);}
}
void boot();
