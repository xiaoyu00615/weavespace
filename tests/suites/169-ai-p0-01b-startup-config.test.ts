/** AI-P0-01B: production startup reads a bounded, trusted config file from the managed store. */
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {readAiStartupFile} from '../../apps/server/src/ai-startup.ts';

const store=resolve('.test-ai-host-store');
const config=JSON.stringify({
 version:1,
 projects:[{projectId:'project-a',rootToken:'1:2:3'}],
 catalog:[{id:'openai',label:'OpenAI',model:'test-model',endpoint:'https://api.openai.com/v1/chat/completions'}],
});
function loader(calls:string[]){
 return (path:string)=>{
  calls.push(path);
  if(path.includes('ai_session_native'))return {listNames(){},openDirectory(){}};
  if(path.includes('ai_credential_vault'))return {read(){return null;},write(){return true;},remove(){return true;}};
  throw Error('unexpected native module');
 };
}
function missing():never{const e=Object.assign(new Error('missing'),{code:'ENOENT'});throw e;}

test('AI startup config is loaded only from <managed-store>/ai-host.json',()=>{
 const calls:string[]=[];let statPath='',readPath='';
 const fs={
  lstat(path:string){statPath=path;return {size:Buffer.byteLength(config),isFile:()=>true,isSymbolicLink:()=>false};},
  readFile(path:string){readPath=path;return config;},
 };
 const factory=readAiStartupFile(store,'win32',loader(calls),fs);
 assert.equal(typeof factory,'function');
 assert.equal(statPath,resolve(store,'ai-host.json'));
 assert.equal(readPath,statPath);
 assert.equal(calls.length,2);
});

test('missing AI config keeps base Host available and does not load native addons',()=>{
 let reads=0;const calls:string[]=[];
 const fs={lstat(){return missing();},readFile(){reads++;throw Error('must not read');}};
 assert.equal(readAiStartupFile(store,'win32',loader(calls),fs),undefined);
 assert.equal(reads,0);assert.equal(calls.length,0);
});

test('AI config symlinks and non-regular files are rejected before reading',()=>{
 for(const shape of [
  {size:10,isFile:()=>false,isSymbolicLink:()=>false},
  {size:10,isFile:()=>false,isSymbolicLink:()=>true},
 ]){
  let reads=0;const calls:string[]=[];
  const fs={lstat(){return shape;},readFile(){reads++;return config;}};
  assert.throws(()=>readAiStartupFile(store,'win32',loader(calls),fs));
  assert.equal(reads,0);assert.equal(calls.length,0);
 }
});

test('oversized, malformed and secret-bearing startup config fail before native loading',()=>{
 for(const value of [
  {size:65537,raw:config},
  {size:10,raw:'{'},
  {size:10,raw:JSON.stringify({version:1,projects:[],catalog:[{id:'bad',label:'Bad',model:'m',endpoint:'https://example.com/v1/chat/completions',apiKey:'must-not-be-stored'}]})},
 ]){
  let reads=0;const calls:string[]=[];
  const fs={lstat(){return {size:value.size,isFile:()=>true,isSymbolicLink:()=>false};},readFile(){reads++;return value.raw;}};
  assert.throws(()=>readAiStartupFile(store,'win32',loader(calls),fs));
  assert.equal(calls.length,0);
 }
});

test('non-Windows startup never loads Windows AI native modules',()=>{
 const calls:string[]=[];
 const fs={lstat(){return {size:Buffer.byteLength(config),isFile:()=>true,isSymbolicLink:()=>false};},readFile(){return config;}};
 assert.throws(()=>readAiStartupFile(store,'linux',loader(calls),fs));
 assert.equal(calls.length,0);
});
