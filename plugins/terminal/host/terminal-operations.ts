import {exactData,opaqueId} from '../../../packages/contracts/terminal.ts';
import {validInput,validSize,PTY_OUTPUT_BYTES} from './pty-wire.ts';
import type {TerminalSessionHandle} from './session-registry.ts';

type Address=Readonly<{sessionId:string;generation:number}>;
type Operation=Address&({kind:'write';text:string}|{kind:'resize';cols:number;rows:number}|
  {kind:'interrupt'}|{kind:'drain'});
type Port=Readonly<{
  write:(handle:TerminalSessionHandle,text:string)=>unknown;
  resize:(handle:TerminalSessionHandle,cols:number,rows:number)=>unknown;
  interrupt:(handle:TerminalSessionHandle)=>unknown;
  drainOutput:(handle:TerminalSessionHandle)=>unknown;
}>;
export const OP_INVALID=Object.freeze({status:'invalid'} as const);
export const OP_DENIED=Object.freeze({status:'denied'} as const);
const ACCEPTED=Object.freeze({status:'accepted'} as const);
const BACKPRESSURE=Object.freeze({status:'backpressure'} as const);
export function decodeOperationPort(raw:unknown):Port|null{
  const p=exactData(raw,['write','resize','interrupt','drainOutput']);
  return p&&Object.values(p).every(v=>typeof v==='function')?Object.freeze(p) as Port:null;
}
function address(x:Record<string,unknown>|null):Address|null{
  return x&&opaqueId(x.sessionId,256)&&typeof x.generation==='number'&&
    Number.isSafeInteger(x.generation)&&x.generation>0
    ?{sessionId:x.sessionId,generation:x.generation}:null;
}
export function decodeOperation(raw:unknown):Operation|null{
  const keys=['sessionId','generation','kind'];
  const short=exactData(raw,keys),a=address(short);
  if(a&&(short?.kind==='interrupt'||short?.kind==='drain'))return {...a,kind:short.kind};
  const text=exactData(raw,[...keys,'text']),b=address(text);
  if(b&&text?.kind==='write'&&validInput(text.text))return {...b,kind:'write',text:text.text};
  const size=exactData(raw,[...keys,'cols','rows']),c=address(size);
  if(c&&size?.kind==='resize'&&validSize(size.cols,size.rows))
    return {...c,kind:'resize',cols:size.cols as number,rows:size.rows as number};
  return null;
}
/** Synchronous trusted adapter only. This helper never decides authorization. */
export function dispatchOperation(port:Port,handle:TerminalSessionHandle,op:Operation){
  const value=op.kind==='write'?port.write(handle,op.text):
    op.kind==='resize'?port.resize(handle,op.cols,op.rows):
    op.kind==='interrupt'?port.interrupt(handle):port.drainOutput(handle);
  // A broken async adapter must not create an unhandled rejection or acceptance.
  if(value instanceof Promise)void value.catch(()=>{});
  if(op.kind==='drain'){
    if(value===null)return OP_DENIED;
    if(typeof value==='string'&&value.length<=PTY_OUTPUT_BYTES&&Buffer.byteLength(value,'utf8')<=PTY_OUTPUT_BYTES)
      return Object.freeze({status:'output' as const,text:value});
  }else{
    if(value===true)return ACCEPTED;
    if(value===false)return BACKPRESSURE;
  }
  throw Error('Invalid synchronous terminal operation result');
}
