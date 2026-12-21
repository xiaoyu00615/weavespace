import {exactData} from '../../../packages/contracts/terminal.ts';
import type {TerminalSessionHandle} from './session-registry.ts';

export const PTY_INPUT_BYTES=4096, PTY_OUTPUT_BYTES=131072, PTY_CREDITS=16;
// Host-side input budget: 64 KiB burst, 4 KiB/s sustained refill, 8 MiB per-session ceiling.
export const PTY_INPUT_BURST_BYTES=65536, PTY_INPUT_REFILL_BYTES_PER_SECOND=4096, PTY_INPUT_TOTAL_BYTES=8388608;
export type PtyFrame =
  | {kind:'write';seq:number;text:string}
  | {kind:'resize';seq:number;cols:number;rows:number}
  | {kind:'interrupt'|'inputAck'|'outputAck';seq:number}
  | {kind:'output';seq:number;text:string};
export function validInput(text: unknown): text is string {
  return typeof text==='string' && text.length>0 && text.length<=PTY_INPUT_BYTES &&
    Buffer.byteLength(text,'utf8')<=PTY_INPUT_BYTES;
}
export function validSize(cols:unknown,rows:unknown): boolean {
  return typeof cols==='number' && Number.isInteger(cols) && cols>=2 && cols<=500 &&
    typeof rows==='number' && Number.isInteger(rows) && rows>=2 && rows<=200;
}
function validSeq(seq:unknown): seq is number {
  return typeof seq==='number' && Number.isSafeInteger(seq) && seq>0;
}
export function readPtyFrame(raw:unknown): PtyFrame|null {
  const short=exactData(raw,['kind','seq']);
  if(short && validSeq(short.seq) && (short.kind==='interrupt'||short.kind==='inputAck'||short.kind==='outputAck'))
    return {kind:short.kind,seq:short.seq};
  const text=exactData(raw,['kind','seq','text']);
  if(text && validSeq(text.seq) && validInput(text.text) && (text.kind==='write'||text.kind==='output'))
    return {kind:text.kind,seq:text.seq,text:text.text};
  const size=exactData(raw,['kind','seq','cols','rows']);
  if(size && size.kind==='resize' && validSeq(size.seq) && validSize(size.cols,size.rows))
    return {kind:'resize',seq:size.seq,cols:size.cols as number,rows:size.rows as number};
  return null;
}
export function toWorker(frame:PtyFrame):boolean {
  return frame.kind==='write'||frame.kind==='resize'||frame.kind==='interrupt'||frame.kind==='outputAck';
}
export function ptyEnvelope(handle:TerminalSessionHandle,frame:PtyFrame) {
  return {kind:'pty',sessionId:handle.sessionId,generation:handle.generation,frame};
}
export function readPtyEnvelope(raw:unknown,handle:TerminalSessionHandle):PtyFrame|null {
  const m=exactData(raw,['kind','sessionId','generation','frame']);
  return m?.kind==='pty'&&m.sessionId===handle.sessionId&&m.generation===handle.generation
    ? readPtyFrame(m.frame):null;
}
