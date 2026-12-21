import {exactData} from '../../../packages/contracts/terminal.ts';
import {PTY_CREDITS, PTY_INPUT_BYTES, PTY_INPUT_BURST_BYTES, PTY_INPUT_REFILL_BYTES_PER_SECOND,
  PTY_INPUT_TOTAL_BYTES, PTY_OUTPUT_BYTES, validInput, validSize, type PtyFrame} from './pty-wire.ts';
import type {WorkerContext} from './worker-lifecycle.ts';
export interface OwnerPtyPort {
  ready():void;
  receive(frame:PtyFrame):boolean;
  stop():void;
}
type Send=(frame:PtyFrame)=>boolean;
type Operation={kind:'write';text:string}|{kind:'resize';cols:number;rows:number}|{kind:'interrupt'};
type Budget=Readonly<{burstBytes:number;refillBytesPerSecond:number;totalLimitBytes:number;now:()=>unknown}>;
export type PtyInputBudgetSnapshot=Readonly<{burstBytes:number;refillBytesPerSecond:number;
  totalLimitBytes:number;totalUsedBytes:number;availableBytes:number;exhausted:boolean}>;
const MAX_BUDGET=1<<30;

function positiveInt(value:unknown,max:number):value is number {
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=max;
}
function decodeBudget(raw:unknown):Budget {
  if(raw===undefined){
    return Object.freeze({burstBytes:PTY_INPUT_BURST_BYTES,
      refillBytesPerSecond:PTY_INPUT_REFILL_BYTES_PER_SECOND,
      totalLimitBytes:PTY_INPUT_TOTAL_BYTES,now:()=>performance.now()});
  }
  const o=exactData(raw,['burstBytes','refillBytesPerSecond','totalLimitBytes','now']);
  if(!o||!positiveInt(o.burstBytes,MAX_BUDGET)||!positiveInt(o.refillBytesPerSecond,MAX_BUDGET)||
    !positiveInt(o.totalLimitBytes,MAX_BUDGET)||typeof o.now!=='function'||
    o.burstBytes<PTY_INPUT_BYTES||o.totalLimitBytes<o.burstBytes)
    throw Error('Invalid PTY input budget');
  return Object.freeze({burstBytes:o.burstBytes,refillBytesPerSecond:o.refillBytesPerSecond,
    totalLimitBytes:o.totalLimitBytes,now:o.now as ()=>unknown});
}

/**
 * Bounded transient transport; a credit acknowledges IPC/native dispatch, not
 * command completion. Input also spends a Host-side byte budget: a token bucket
 * (burst, sustained refill) plus a cumulative per-session ceiling. The budget is
 * fail-closed on clock faults; it bounds bytes accepted toward the PTY, not
 * kernel/shell consumption (node-pty exposes no consumption signal).
 */
export function createPtyHostPort(context:WorkerContext,send:Send,rawBudget?:unknown) {
  const plan=decodeBudget(rawBudget);
  let admitted=false, stopped=false, nextInput=1, nextAck=1, nextOutput=1;
  let bytes=0;
  let tokens=plan.burstBytes, lastMs:number|null=null, totalUsed=0, faulted=false;
  const chunks: {seq:number;text:string}[]=[];
  function stop():void {stopped=true;admitted=false;chunks.length=0;bytes=0;}
  function active():boolean {return admitted&&!stopped&&!context.signal.aborted;}
  function ready():void {if(!stopped&&!context.signal.aborted)admitted=true;}
  function refresh():boolean {
    if(faulted)return false;
    let t:unknown;
    try{t=plan.now();}catch{faulted=true;return false;}
    if(typeof t!=='number'||!Number.isFinite(t)||t<0){faulted=true;return false;}
    if(lastMs===null){lastMs=t;return true;}
    if(t<lastMs){faulted=true;tokens=0;return false;}
    const elapsed=t-lastMs;lastMs=t;
    if(elapsed>0)tokens=Math.min(plan.burstBytes,tokens+elapsed*plan.refillBytesPerSecond/1000);
    return true;
  }
  function reserve(cost:number):boolean {
    if(cost<=0)return true;
    if(!refresh())return false;
    if(totalUsed+cost>plan.totalLimitBytes)return false;
    if(tokens<cost)return false;
    tokens-=cost;totalUsed+=cost;
    return true;
  }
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
  function submit(op:Operation,cost:number):boolean {
    if(!active()||nextInput-nextAck>=PTY_CREDITS||!Number.isSafeInteger(nextInput))return false;
    if(!reserve(cost))return false;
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
  function budget():PtyInputBudgetSnapshot {
    if(!faulted)refresh();
    return Object.freeze({burstBytes:plan.burstBytes,refillBytesPerSecond:plan.refillBytesPerSecond,
      totalLimitBytes:plan.totalLimitBytes,totalUsedBytes:totalUsed,
      availableBytes:faulted?0:Math.floor(tokens),
      exhausted:faulted||totalUsed>=plan.totalLimitBytes});
  }
  return Object.freeze({ready,receive,stop,drain,budget,
    write:(text:unknown)=>validInput(text)&&submit({kind:'write',text},Buffer.byteLength(text,'utf8')),
    resize:(cols:unknown,rows:unknown)=>validSize(cols,rows)&&submit({kind:'resize',cols:cols as number,rows:rows as number},0),
    interrupt:()=>submit({kind:'interrupt'},0)});
}
