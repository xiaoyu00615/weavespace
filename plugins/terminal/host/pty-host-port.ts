import {PTY_CREDITS, PTY_OUTPUT_BYTES, validInput, validSize, type PtyFrame} from './pty-wire.ts';
import type {WorkerContext} from './worker-lifecycle.ts';
export interface OwnerPtyPort {
  ready():void;
  receive(frame:PtyFrame):boolean;
  stop():void;
}
type Send=(frame:PtyFrame)=>boolean;
type Operation={kind:'write';text:string}|{kind:'resize';cols:number;rows:number}|{kind:'interrupt'};

/** Bounded transient transport; a credit acknowledges IPC/native dispatch, not command completion. */
export function createPtyHostPort(context:WorkerContext,send:Send) {
  let admitted=false, stopped=false, nextInput=1, nextAck=1, nextOutput=1;
  let bytes=0;
  const chunks: {seq:number;text:string}[]=[];
  function stop():void {stopped=true;admitted=false;chunks.length=0;bytes=0;}
  function active():boolean {return admitted&&!stopped&&!context.signal.aborted;}
  function ready():void {if(!stopped&&!context.signal.aborted)admitted=true;}
  function receive(frame:PtyFrame):boolean {
    if(!active())return false;
    if(frame.kind==='inputAck'){
      if(frame.seq!==nextAck||frame.seq>=nextInput)return false;
      nextAck++;return true;
    }
    if(frame.kind!=='output'||frame.seq!==nextOutput||chunks.length>=PTY_CREDITS)return false;
    const n=Buffer.byteLength(frame.text,'utf8');
    if(bytes+n>PTY_OUTPUT_BYTES)return false;
    nextOutput++;bytes+=n;chunks.push({seq:frame.seq,text:frame.text});return true;
  }
  function submit(op:Operation):boolean {
    if(!active()||nextInput-nextAck>=PTY_CREDITS||!Number.isSafeInteger(nextInput))return false;
    const seq=nextInput++;
    return send({...op,seq});
  }
  function drain():string|null {
    if(!active())return null;
    const pending=chunks.splice(0);bytes=0;
    const result=pending.map(c=>c.text).join('');
    for(const c of pending)if(!send({kind:'outputAck',seq:c.seq}))return null;
    return result;
  }
  return Object.freeze({ready,receive,stop,drain,
    write:(text:unknown)=>validInput(text)&&submit({kind:'write',text}),
    resize:(cols:unknown,rows:unknown)=>validSize(cols,rows)&&submit({kind:'resize',cols:cols as number,rows:rows as number}),
    interrupt:()=>submit({kind:'interrupt'})});
}
