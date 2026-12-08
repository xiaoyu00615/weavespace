/** AI-F02: pure transaction contract only; never writes a project. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
type Scope={projectDataId:string;sessionId:string};
type Message={role:'user'|'assistant';content:string};
type Request={mutationId:string;expectedHead:string|null;message:Message};
type Read=(digest:string)=>string|null;
type Recovered={status:'ready';revision:number;head:string|null;messages:readonly Message[]}|{status:'conflict'|'unavailable'|'invalid'};
type Planned={status:'prepared';expectedHead:string|null;digest:string;revision:number;segment:string}|{status:'duplicate';digest:string;revision:number}|{status:'conflict'|'unavailable'|'invalid'};
type Port={recoverSession(scope:Scope,head:string|null,read:Read):Recovered;planSessionAppend(scope:Scope,head:string|null,read:Read,request:Request):Planned};
const P='12345678-1234-4123-8123-123456789abc',S='12345678-1234-4123-8123-123456789abd',T='12345678-1234-4123-8123-123456789abe';
const scope={projectDataId:P,sessionId:S};
const id=(n:number)=>'aaaaaaaa-bbbb-4ccc-8ddd-'+String(n).padStart(12,'0');
const msg=(content:string,role:Message['role']='user'):Message=>({role,content});
const digest=(raw:string)=>createHash('sha256').update(raw,'utf8').digest('hex');
function segment(s:Scope,revision:number,parent:string|null,mutationId:string,message:Message){
 const raw=JSON.stringify({version:1,projectDataId:s.projectDataId,sessionId:s.sessionId,revision,parent,mutationId,message:{role:message.role,content:message.content}});
 return {raw,digest:digest(raw)};
}
async function port():Promise<Port>{
 const url=new URL('../../packages/storage/ai-session-transaction.ts',import.meta.url);
 assert.ok(existsSync(url),'AI-F02 missing pure session transaction module');
 return import(url.href) as Promise<Port>;
}
function ledger(){
 const map=new Map<string,string>(),reads:string[]=[];
 return {map,reads,read:(k:string)=>{reads.push(k);return map.get(k)??null;},add:(s:ReturnType<typeof segment>)=>{map.set(s.digest,s.raw);return s.digest;}};
}
const req=(n:number,expectedHead:string|null,message:Message):Request=>({mutationId:id(n),expectedHead,message});
function ready(v:Recovered):Extract<Recovered,{status:'ready'}>{assert.equal(v.status,'ready');return v;}
function prepared(v:Planned):Extract<Planned,{status:'prepared'}>{assert.equal(v.status,'prepared');return v;}
test('T01 empty committed head does not enumerate or adopt staged fragments',async()=>{
 const p=await port(),l=ledger();l.add(segment(scope,1,null,id(1),msg('uncommitted')));
 const r=ready(p.recoverSession(scope,null,l.read));assert.deepEqual(r,{status:'ready',revision:0,head:null,messages:[]});assert.deepEqual(l.reads,[]);
});
test('T02 prepare append is canonical content-addressed immutable plan, not a write',async()=>{
 const p=await port(),l=ledger(),m=msg('中文\nhistory'),expected=segment(scope,1,null,id(1),m);
 const result=prepared(p.planSessionAppend(scope,null,l.read,req(1,null,m)));
 assert.deepEqual(result,{status:'prepared',expectedHead:null,digest:expected.digest,revision:1,segment:expected.raw});assert.equal(l.map.size,0);assert.deepEqual(l.reads,[]);
 assert.ok(Object.isFrozen(result));
});
test('T03 recovery follows only the committed chain and preserves message order',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('one'))),b=l.add(segment(scope,2,a,id(2),msg('two','assistant')));
 const orphan=l.add(segment(scope,2,a,id(3),msg('orphan')));
 const r=ready(p.recoverSession(scope,b,l.read));assert.deepEqual(r,{status:'ready',revision:2,head:b,messages:[msg('one'),msg('two','assistant')]});
 assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.messages)&&r.messages.every(Object.isFrozen));assert.ok(!l.reads.includes(orphan));
});
test('T04 stale head conflicts without appending, fresh plan advances exactly one revision',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('one')));
 assert.deepEqual(p.planSessionAppend(scope,a,l.read,req(2,null,msg('stale'))),{status:'conflict'});
 const n=prepared(p.planSessionAppend(scope,a,l.read,req(2,a,msg('fresh'))));assert.equal(n.revision,2);assert.equal(n.expectedHead,a);assert.equal(l.map.size,1);
});
test('T05 exact retry recognizes committed mutation even after subsequent commit',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('one'))),b=l.add(segment(scope,2,a,id(2),msg('two')));
 assert.deepEqual(p.planSessionAppend(scope,b,l.read,req(1,null,msg('one'))),{status:'duplicate',digest:a,revision:1});
 assert.deepEqual(p.planSessionAppend(scope,b,l.read,req(1,null,msg('different'))),{status:'conflict'});
 assert.deepEqual(p.planSessionAppend(scope,b,l.read,req(1,b,msg('one'))),{status:'conflict'});assert.equal(l.map.size,2);
});
test('T06 staged or unknown-outcome fragment is not treated as a committed retry',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('one'))),s=segment(scope,2,a,id(2),msg('staged'));
 l.add(s);const r=prepared(p.planSessionAppend(scope,a,l.read,req(2,a,msg('staged'))));assert.equal(r.digest,s.digest);assert.equal(r.revision,2);assert.equal(l.map.size,2);
 // This is deterministic planning, not permission to replay an uncertain write. Writer must reconcile publication first.
});
test('T07 missing, corrupt and wrong-digest committed fragments never expose partial history',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('private one'))),b=l.add(segment(scope,2,a,id(2),msg('private two')));
 l.map.delete(a);assert.deepEqual(p.recoverSession(scope,b,l.read),{status:'conflict'});assert.deepEqual(p.planSessionAppend(scope,b,l.read,req(3,b,msg('no'))),{status:'conflict'});
 l.map.set(a,'{');assert.deepEqual(p.recoverSession(scope,b,l.read),{status:'conflict'});
 l.map.set(b,l.map.get(b)!+' ');assert.deepEqual(p.recoverSession(scope,b,l.read),{status:'conflict'});
});
test('T08 copied foreign project/session, gaps and duplicate mutation IDs fail closed',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('one')));
 for(const s of [segment({...scope,projectDataId:T},1,null,id(2),msg('foreign')),segment({...scope,sessionId:T},1,null,id(2),msg('foreign')),segment(scope,3,a,id(2),msg('gap')),segment(scope,2,a,id(1),msg('duplicate')),segment(scope,2,null,id(2),msg('no parent'))]){
  assert.deepEqual(p.recoverSession(scope,l.add(s),l.read),{status:'conflict'});
 }
});
test('T09 unknown schema, duplicate keys, extra fields and noncanonical bytes are rejected',async()=>{
 const p=await port(),l=ledger(),a=segment(scope,1,null,id(1),msg('one'));
 for(const raw of [a.raw.replace('"version":1','"version":2'),a.raw.replace('"version":1','"version":1,"version":1'),a.raw.replace('"revision":1','"revision":1,"path":"private"'),a.raw+'\n']){
  const d=digest(raw);l.map.set(d,raw);assert.deepEqual(p.recoverSession(scope,d,l.read),{status:'conflict'});
 }
});
test('T10 invalid scope/head/request is rejected before fragment reads',async()=>{
 const p=await port(),l=ledger(),a=l.add(segment(scope,1,null,id(1),msg('one')));
 assert.deepEqual(p.recoverSession({...scope,sessionId:'../foreign'},a,l.read),{status:'invalid'});
 assert.deepEqual(p.recoverSession(scope,'../bad',l.read),{status:'invalid'});
 for(const input of [{...req(2,a,msg('x')),mutationId:'../bad'},{...req(2,a,msg('')),extra:'secret'},req(2,a,msg('')),req(2,a,msg('x'.repeat(65537))),req(2,a,msg('\ud800')),{...req(2,a,msg('x')),message:{role:'tool',content:'x'}},{...req(2,a,msg('x')),message:{role:'user',content:'x',credential:'secret'}}]){
  assert.deepEqual(p.planSessionAppend(scope,a,l.read,input as Request),{status:'invalid'});
 }assert.deepEqual(l.reads,[]);
});
test('T11 actual fragment reader failure is unavailable, no raw error or partial history',async()=>{
 const p=await port(),a=segment(scope,1,null,id(1),msg('one'));
 const read=()=>{throw Error('private absolute path / credentials');};
 assert.deepEqual(p.recoverSession(scope,a.digest,read),{status:'unavailable'});
 assert.deepEqual(p.planSessionAppend(scope,a.digest,read,req(2,a.digest,msg('no'))),{status:'unavailable'});
});
test('T12 bounded committed chain and segment length; no unbounded replay or partial history',async()=>{
 const p=await port(),l=ledger();let head:string|null=null;
 for(let i=1;i<=513;i++)head=l.add(segment(scope,i,head,id(i),msg('x')));
 assert.deepEqual(p.recoverSession(scope,head,l.read),{status:'conflict'});assert.ok(l.reads.length<=512);
 l.reads.length=0;const huge=segment(scope,1,null,id(1),msg('x'.repeat(65537)));assert.deepEqual(p.recoverSession(scope,l.add(huge),l.read),{status:'conflict'});assert.equal(l.reads.length,1);
});
