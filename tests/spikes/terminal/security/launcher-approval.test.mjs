import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { attachAiModeTerminal } from '../../../../tools/dev/ai-mode-terminal.mjs';

function fakeChild(){
  const child=new EventEmitter();
  child.connected=true;
  child.sent=[];
  child.send=(message,callback)=>{child.sent.push(message);callback?.(null);return true};
  return child;
}
function extractCode(lines){
  const line=lines.find(x=>/\bTRUST [A-F0-9]{8}\b/.test(x));
  assert.ok(line,'trusted parent must display one-time code');
  return line.match(/\bTRUST ([A-F0-9]{8})\b/)[1];
}

test('trusted launcher approval is parent-side, one-time and rejects child self-approval',()=>{
  const child=fakeChild();const lines=[];
  const broker=attachAiModeTerminal(child,line=>lines.push(line));
  try{
    const id=randomUUID();
    child.emit('message',{type:'ws-ai-mode-request',id,remember:false});
    const code=extractCode(lines);
    child.emit('message',{type:'ws-ai-mode-answer',id,approved:true});
    assert.equal(child.sent.length,0,'Host/renderer cannot answer its own parent approval');
    assert.equal(broker.line('TRUST 0000000'),false);
    assert.equal(child.sent.length,0,'wrong code must not approve');
    assert.equal(broker.line('TRUST '+code),true);
    assert.deepEqual(child.sent,[{type:'ws-ai-mode-answer',id,approved:true}]);
  }finally{broker.close()}
});

test('trusted launcher denies concurrent request and explicit DENY',()=>{
  const child=fakeChild();const lines=[];
  const broker=attachAiModeTerminal(child,line=>lines.push(line));
  try{
    const first=randomUUID(),second=randomUUID();
    child.emit('message',{type:'ws-ai-mode-request',id:first,remember:false});
    extractCode(lines);
    child.emit('message',{type:'ws-ai-mode-request',id:second,remember:false});
    assert.deepEqual(child.sent[0],{type:'ws-ai-mode-answer',id:second,approved:false});
    assert.equal(broker.line('DENY'),true);
    assert.deepEqual(child.sent[1],{type:'ws-ai-mode-answer',id:first,approved:false});
  }finally{broker.close()}
});

test('invalid IPC request is ignored and closing broker denies pending approval',()=>{
  const child=fakeChild();const lines=[];
  const broker=attachAiModeTerminal(child,line=>lines.push(line));
  const id=randomUUID();
  try{
    child.emit('message',{type:'ws-ai-mode-request',id:'not-a-uuid',remember:false});
    assert.equal(lines.length,0);
    child.emit('message',{type:'ws-ai-mode-request',id,remember:false});
    extractCode(lines);
    broker.close();
    assert.deepEqual(child.sent,[{type:'ws-ai-mode-answer',id,approved:false}]);
  }finally{broker.close()}
});

test('T5G4-A01 closed broker denies pending and every later request immediately; close is idempotent',()=>{
  const child=fakeChild();const lines=[];
  const broker=attachAiModeTerminal(child,line=>lines.push(line));
  const first=randomUUID(),later=randomUUID();
  try{
    child.emit('message',{type:'ws-ai-mode-request',id:first,remember:false});
    const code=extractCode(lines);
    assert.equal(lines.length,3);
    broker.close();
    assert.deepEqual(child.sent,[{type:'ws-ai-mode-answer',id:first,approved:false}]);
    assert.equal(broker.line('TRUST '+code),false,'closed broker cannot approve anything');
    broker.close();
    assert.equal(child.sent.length,1,'repeated close sends no duplicate message');
    child.emit('message',{type:'ws-ai-mode-request',id:later,remember:true});
    assert.deepEqual(child.sent[1],{type:'ws-ai-mode-answer',id:later,approved:false});
    assert.equal(lines.length,3,'closed broker never prints a new prompt');
    child.emit('message',{type:'ws-ai-mode-request',id:'not-a-uuid',remember:false});
    child.emit('message',{type:'ws-ai-mode-request',id:later,remember:'yes'});
    assert.equal(child.sent.length,2,'malformed requests stay ignored after close');
  }finally{broker.close()}
});

test('T5G4-A02 launcher stdin close is wired to acknowledge the pending parent prompt',()=>{
  const source=readFileSync(fileURLToPath(new URL('../../../../tools/dev/v01-launcher.mjs',import.meta.url)),'utf8');
  assert.match(source,/reader\.on\('close',\s*\(\)\s*=>\s*\{[^}]*modeTerminal\?\.close\(\);?/);
});
