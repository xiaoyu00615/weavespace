import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPtyHostPort} from '../../../../plugins/terminal/host/pty-host-port.ts';
import {PTY_INPUT_BYTES} from '../../../../plugins/terminal/host/pty-wire.ts';

function make(budget){
  const controller=new AbortController(),sent=[];let acked=0;
  const port=createPtyHostPort({signal:controller.signal,notify:()=>false},frame=>{sent.push(frame);return true;},budget);
  return {port,sent,controller,
    inputFrames(){return sent.filter(f=>f.kind==='write'||f.kind==='resize'||f.kind==='interrupt');},
    ack(){
      for(const f of sent){
        if(f.seq===undefined||f.kind==='output'||f.kind==='outputAck')continue;
        if(f.seq<=acked)continue;
        acked++;
        assert.equal(port.receive({kind:'inputAck',seq:acked}),true,'ack '+acked);
      }
    }};
}

test('T5-03-G01 default input budget exposes burst, refill and session ceiling constants',async()=>{
  const wire=await import('../../../../plugins/terminal/host/pty-wire.ts');
  assert.equal(wire.PTY_INPUT_BURST_BYTES,65536);
  assert.equal(wire.PTY_INPUT_REFILL_BYTES_PER_SECOND,4096);
  assert.equal(wire.PTY_INPUT_TOTAL_BYTES,8388608);
  const h=make(undefined);h.port.ready();
  assert.deepEqual(h.port.budget(),{burstBytes:65536,refillBytesPerSecond:4096,totalLimitBytes:8388608,
    totalUsedBytes:0,availableBytes:65536,exhausted:false});
  assert.equal(h.port.write('x'.repeat(PTY_INPUT_BYTES)),true);
  h.ack();
  const after=h.port.budget();
  assert.equal(after.totalUsedBytes,4096);
  // Default clock is real time: refill never lowers availability and is capped at burst.
  assert.ok(after.availableBytes>=65536-4096&&after.availableBytes<=65536);
  assert.equal(after.exhausted,false);
});

test('T5-03-G02 rate budget refuses whole frames, refills up to burst and stops at the session ceiling',async()=>{
  let clock=1000;
  const h=make({burstBytes:8192,refillBytesPerSecond:4096,totalLimitBytes:16384,now:()=>clock});
  h.port.ready();
  assert.equal(h.port.write('a'.repeat(4096)),true);h.ack();
  assert.equal(h.port.write('b'.repeat(4096)),true);h.ack();
  assert.equal(h.port.write('c'.repeat(4096)),false);
  assert.deepEqual(h.inputFrames().map(f=>f.seq),[1,2]);
  let s=h.port.budget();assert.equal(s.availableBytes,0);assert.equal(s.totalUsedBytes,8192);assert.equal(s.exhausted,false);
  clock+=500; // 2048 bytes refilled: less than one full frame, still refused
  assert.equal(h.port.write('d'.repeat(4096)),false);
  assert.equal(h.port.budget().totalUsedBytes,8192);
  clock+=500; // 4096 bytes more: one whole frame accepted
  assert.equal(h.port.write('e'.repeat(4096)),true);h.ack();
  assert.deepEqual(h.inputFrames().map(f=>f.seq),[1,2,3]);
  clock+=10000;
  assert.equal(h.port.budget().availableBytes,8192); // refill is capped at burst
  assert.equal(h.port.write('f'.repeat(4096)),true);h.ack();
  s=h.port.budget();assert.equal(s.totalUsedBytes,16384);assert.equal(s.exhausted,true);
  clock+=60000;
  assert.equal(h.port.write('g'.repeat(4096)),false); // cumulative ceiling wins over tokens
  assert.equal(h.port.interrupt(),true);h.ack(); // zero-byte control still accepted
  assert.equal(h.port.resize(80,24),true);h.ack();
  assert.equal(h.port.budget().totalUsedBytes,16384);
  assert.deepEqual(h.inputFrames().map(f=>f.kind),['write','write','write','write','interrupt','resize']);
});

test('T5-03-G03 byte accounting uses UTF-8 size not character count',async()=>{
  let clock=0;
  const h=make({burstBytes:8192,refillBytesPerSecond:1,totalLimitBytes:65536,now:()=>clock});
  h.port.ready();
  const text='中'.repeat(1365); // 4095 UTF-8 bytes
  assert.equal(h.port.write(text),true);h.ack();
  assert.equal(h.port.budget().totalUsedBytes,4095);
  assert.equal(h.port.write(text),true);h.ack();
  assert.equal(h.port.budget().totalUsedBytes,8190);
  assert.equal(h.port.write(text),false); // only 2 bytes of burst left
  assert.equal(h.port.budget().totalUsedBytes,8190);
});

test('T5-03-G04 malformed budget options are rejected before any frame or getter access',async()=>{
  let reads=0,calls=0;
  const send=()=>{calls++;return true;};
  const now=()=>0;
  const good={burstBytes:8192,refillBytesPerSecond:4096,totalLimitBytes:16384,now};
  const getter={};Object.defineProperty(getter,'now',{enumerable:true,get(){reads++;return now;}});
  const ctx=()=>({signal:new AbortController().signal,notify:()=>false});
  for(const raw of [null,{}, {...good,extra:true},{...good,burstBytes:4095},{...good,burstBytes:8192.5},
    {...good,burstBytes:16385},{...good,totalLimitBytes:8191},{...good,totalLimitBytes:16384.5},
    {...good,refillBytesPerSecond:0},{...good,refillBytesPerSecond:-1},{...good,refillBytesPerSecond:Infinity},
    {...good,now:null},{...good,now:getter},{...good,burstBytes:'8192'}])
    assert.throws(()=>createPtyHostPort(ctx(),send,raw));
  assert.equal(reads,0);assert.equal(calls,0);
  const port=createPtyHostPort(ctx(),send);
  assert.equal(port.budget().burstBytes,65536);
});

test('T5-03-G05 clock faults and rollback fail closed and stay closed while zero-byte controls remain usable',async()=>{
  for(const mode of ['throw','NaN','negative','Infinity','rollback']){
    let clock=1000,calls=0;
    const now=()=>{
      calls++;
      if(mode==='throw')throw Error('clock');
      if(mode==='NaN')return NaN;
      if(mode==='negative')return -1;
      if(mode==='Infinity')return Infinity;
      if(mode==='rollback')return calls===1?clock:clock-1;
      return clock;
    };
    const h=make({burstBytes:8192,refillBytesPerSecond:4096,totalLimitBytes:16384,now});
    h.port.ready();
    if(mode==='rollback'){assert.equal(h.port.budget().availableBytes,8192);assert.equal(h.port.write('a'.repeat(4096)),false,mode);}
    else assert.equal(h.port.write('a'.repeat(4096)),false,mode);
    assert.equal(h.inputFrames().length,0,mode);
    clock+=100000;
    assert.equal(h.port.write('a'.repeat(4096)),false,mode+' sticky');
    const s=h.port.budget();assert.equal(s.exhausted,true,mode);assert.equal(s.availableBytes,0,mode);
    assert.equal(h.port.interrupt(),true,mode+' interrupt');
    h.ack();
    assert.equal(h.port.resize(80,24),true,mode+' resize');
  }
});

test('T5-03-G06 refused budget keeps sequence contiguous and stop or abort refuses later input',async()=>{
  let clock=0;
  const h=make({burstBytes:4096,refillBytesPerSecond:1,totalLimitBytes:8192,now:()=>clock});
  h.port.ready();
  assert.equal(h.port.write('a'.repeat(4096)),true);h.ack();
  assert.equal(h.port.write('b'.repeat(4096)),false);
  assert.equal(h.port.write('c'.repeat(4096)),false);
  assert.deepEqual(h.inputFrames().map(f=>f.seq),[1]);
  assert.equal(h.port.interrupt(),true);h.ack();
  assert.equal(h.port.resize(80,24),true);h.ack();
  assert.deepEqual(h.inputFrames().map(f=>f.seq),[1,2,3]);
  assert.equal(h.port.budget().totalUsedBytes,4096);
  h.port.stop();
  assert.equal(h.port.write('d'.repeat(10)),false);
  assert.equal(h.port.interrupt(),false);
  assert.equal(h.port.resize(80,24),false);
  const b=make({burstBytes:4096,refillBytesPerSecond:1,totalLimitBytes:8192,now:()=>clock});
  b.port.ready();
  b.controller.abort();
  assert.equal(b.port.write('e'.repeat(10)),false);
  assert.equal(b.port.interrupt(),false);
});

test('T5-03-G07 paste delivered across backpressure keeps every frame in order without loss',async()=>{
  let clock=0;
  const h=make({burstBytes:4096,refillBytesPerSecond:4096,totalLimitBytes:65536,now:()=>clock});
  h.port.ready();
  const chunks=Array.from({length:20},(_,i)=>String.fromCharCode(65+i%26).repeat(1024));
  const accepted=[];
  for(const text of chunks){
    let guard=0;
    while(h.port.write(text)!==true){
      clock+=250; // 1024 bytes refill per step
      assert.ok(++guard<10,'progress stalled');
    }
    accepted.push(text);
    h.ack();
  }
  const frames=h.inputFrames();
  assert.equal(frames.length,20);
  assert.deepEqual(frames.map(f=>f.seq),Array.from({length:20},(_,i)=>i+1));
  assert.equal(frames.map(f=>f.text).join(''),chunks.join(''));
  assert.equal(frames.map(f=>f.text).join(''),chunks.join(''));
  assert.equal(h.port.budget().totalUsedBytes,20480);
});
