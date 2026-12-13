import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import type {SessionStoreContext,SessionNativePort} from '../../packages/storage/ai-session-store.ts';
type Scope=SessionStoreContext['scope'];
type RecordInput={revision:number;parent:string|null;mutationId:string;title:string};
type RecordValue=RecordInput&Scope&{version:1};
type Codec={MAX_TITLE_REVISIONS:number;MAX_TITLE_RECORD_BYTES:number;titleSlotName(n:number):string|null;encodeSessionTitle(scope:Scope,r:RecordInput):string|null;decodeSessionTitle(scope:Scope,revision:number,raw:string):RecordValue|null};
type Ready={status:'ready'|'committed'|'duplicate';revision:number;head:string|null;title:string|null};
type Result=Ready|{status:'invalid'|'conflict'|'unknown'|'unavailable'|'limit'};
type Rename={expectedRevision:number;expectedHead:string|null;mutationId:string;title:string};
type Store={readStoredSessionTitle(c:SessionStoreContext):Result;renameStoredSessionTitle(c:SessionStoreContext,r:Rename):Result};
async function codec():Promise<Codec>{
 const path=new URL('../../packages/storage/ai-session-title.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-05 expected missing title codec');
 return import(path.href) as Promise<Codec>;
}
async function store():Promise<Store>{
 const p=await import('../../packages/storage/ai-session-store.ts') as unknown as Store;
 assert.equal(typeof p.readStoredSessionTitle,'function','AI-UX-05 expected missing title store read');
 assert.equal(typeof p.renameStoredSessionTitle,'function','AI-UX-05 expected missing title store rename');
 return p;
}
const scope={projectDataId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000001',sessionId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000002'};
const mutation=(i:number)=>'bbbbbbbb-bbbb-4ccc-8ddd-'+String(i).padStart(12,'0');
const record:RecordInput={revision:1,parent:null,mutationId:mutation(1),title:'设计😀'};
const first:Rename={expectedRevision:0,expectedHead:null,mutationId:mutation(1),title:'设计😀'};
function fixture(){
 const files=new Map<string,Buffer>(),reads:string[]=[];let allowed=true,publishMode:'normal'|'lost'|'race'|'revoke'='normal',writes=0;
 const absent=()=>Object.assign(Error('absent'),{code:'ENOENT'});
 type Stage={bytes:Buffer};
 const port:SessionNativePort={
  readFile(_p,name,max){reads.push(name);const b=files.get(name);if(!b)throw absent();if(b.length>max)throw Error('size');return Buffer.from(b);},
  createFile(_p,_n,bytes){return {bytes:Buffer.from(bytes)};},
  publishNoReplace(_p,stage,name){writes++;if(files.has(name)||publishMode==='race')throw Object.assign(Error('conflict'),{code:'EEXIST'});
   files.set(name,Buffer.from((stage as Stage).bytes));if(publishMode==='revoke')allowed=false;return publishMode!=='lost';},
  discardStagedFile(){return true;},close(){return true;}
 };
 const c:SessionStoreContext={port,parent:{},scope,authorized:()=>allowed};
 return {c,files,reads,writes:()=>writes,mode:(m:typeof publishMode)=>{publishMode=m;},allow:(v:boolean)=>{allowed=v;}};
}
const ready=(r:Result):Ready=>{assert.ok(r.status==='ready'||r.status==='committed'||r.status==='duplicate');return r as Ready;};
test('AIUX05-T01 canonical title codec exact scope and bounded slot names',async()=>{
 const p=await codec();assert.equal(p.MAX_TITLE_REVISIONS,64);assert.equal(p.MAX_TITLE_RECORD_BYTES,1024);
 const raw=p.encodeSessionTitle(scope,record);assert.ok(raw);assert.equal(raw,JSON.stringify({version:1,...scope,...record}));
 assert.deepEqual(p.decodeSessionTitle(scope,1,raw),{version:1,...scope,...record});
 assert.equal(p.titleSlotName(1),'title-000001.json');assert.equal(p.titleSlotName(65),'title-000065.json');
 for(const v of [0,66,-1,1.5,NaN])assert.equal(p.titleSlotName(v),null);
});
test('AIUX05-T02 reject noncanonical, foreign, malformed, overlong or extra fields',async()=>{
 const p=await codec(),raw=p.encodeSessionTitle(scope,record)!;
 for(const v of [{...record,title:' bad '},{...record,title:'x'.repeat(81)},{...record,title:'x\n'},{...record,title:'x\u202e'},{...record,title:'\ud800'},{...record,parent:'a'.repeat(64)},{...record,mutationId:'invalid'},{...record,extra:true}])assert.equal(p.encodeSessionTitle(scope,v),null);
 for(const r of [raw+' ',raw.replace('"version":1','"version":1,"version":1'),raw.replace(scope.sessionId,mutation(2)),raw.replace('"revision":1','"revision":2')])assert.equal(p.decodeSessionTitle(scope,1,r),null);
});
test('AIUX05-T03 actual store logic: empty, append, explicit duplicate, CAS, independent body',async()=>{
 const p=await store(),f=fixture(),body=Buffer.from('unrelated body');f.files.set('commit-000001.json',body);
 assert.deepEqual(p.readStoredSessionTitle(f.c),{status:'ready',revision:0,head:null,title:null});
 const one=ready(p.renameStoredSessionTitle(f.c,first));assert.equal(one.status,'committed');assert.equal(one.title,first.title);assert.equal(one.revision,1);assert.match(one.head!,/^[a-f0-9]{64}$/);
 assert.equal(p.renameStoredSessionTitle(f.c,first).status,'duplicate');assert.equal(f.writes(),1);
 assert.equal(p.renameStoredSessionTitle(f.c,{...first,title:'other'}).status,'conflict');
 const next={expectedRevision:1,expectedHead:one.head,mutationId:mutation(2),title:'second'};
 assert.equal(p.renameStoredSessionTitle(f.c,{...next,expectedHead:'0'.repeat(64)}).status,'conflict');
 const two=ready(p.renameStoredSessionTitle(f.c,next));assert.equal(two.revision,2);assert.equal(two.title,'second');
 assert.equal(p.renameStoredSessionTitle(f.c,first).status,'conflict');assert.deepEqual(f.files.get('commit-000001.json'),body);
 assert.ok(f.reads.every(n=>/^title-\d{6}\.json$/.test(n)));
});
test('AIUX05-T04 gap, tampered parent and foreign data fail closed; no auto repair',async()=>{
 const p=await store(),c=await codec(),f=fixture();
 f.files.set('title-000002.json',Buffer.from(c.encodeSessionTitle(scope,{...record,revision:2,parent:'a'.repeat(64)})!));
 assert.equal(p.readStoredSessionTitle(f.c).status,'conflict');assert.equal(p.renameStoredSessionTitle(f.c,first).status,'conflict');assert.equal(f.writes(),0);
 const g=fixture();g.files.set('title-000001.json',Buffer.from(c.encodeSessionTitle({...scope,sessionId:mutation(4)},record)!));
 assert.equal(p.readStoredSessionTitle(g.c).status,'conflict');assert.equal(g.writes(),0);
});
test('AIUX05-T05 race, uncertain publication, authority loss and explicit reread',async()=>{
 const p=await store(),f=fixture();
 f.mode('race');assert.equal(p.renameStoredSessionTitle(f.c,first).status,'conflict');assert.equal(f.writes(),1);
 f.mode('lost');assert.equal(p.renameStoredSessionTitle(f.c,first).status,'unknown');assert.equal(f.writes(),2);
 const r=ready(p.readStoredSessionTitle(f.c));assert.equal(r.title,first.title);
 f.mode('revoke');assert.equal(p.renameStoredSessionTitle(f.c,{expectedRevision:1,expectedHead:r.head,mutationId:mutation(2),title:'next'}).status,'unknown');
 assert.equal(p.readStoredSessionTitle(f.c).status,'unavailable');
 const before=f.writes();assert.equal(p.renameStoredSessionTitle(f.c,first).status,'unavailable');assert.equal(f.writes(),before);
});
test('AIUX05-T06 bounded journal capacity, overflow detection and no overwrite',async()=>{
 const p=await store(),f=fixture();let r=ready(p.readStoredSessionTitle(f.c));
 for(let i=1;i<=64;i++)r=ready(p.renameStoredSessionTitle(f.c,{expectedRevision:r.revision,expectedHead:r.head,mutationId:mutation(i),title:'title '+i}));
 assert.equal(r.revision,64);assert.equal(f.writes(),64);
 assert.equal(p.renameStoredSessionTitle(f.c,{expectedRevision:64,expectedHead:r.head,mutationId:mutation(65),title:'overflow'}).status,'limit');
 assert.equal(f.writes(),64);f.files.set('title-000065.json',Buffer.from('overflow'));
 assert.equal(p.readStoredSessionTitle(f.c).status,'conflict');
});

test('AIUX05-T07 accessor fields and invalid UTF8 are rejected; no hidden mutation',async()=>{
 const c=await codec(),p=await store(),f=fixture();let touched=false;
 const input={...record};Object.defineProperty(input,'title',{enumerable:true,get(){touched=true;return 'unsafe';}});
 assert.equal(c.encodeSessionTitle(scope,input),null);assert.equal(touched,false);
 f.files.set('title-000001.json',Buffer.from([0xc0,0xaf]));
 assert.equal(p.readStoredSessionTitle(f.c).status,'conflict');assert.equal(f.writes(),0);
});
test('AIUX05-T08 authority loss mid-read is sticky and no title is projected',async()=>{
 const p=await store(),f=fixture();assert.equal(p.renameStoredSessionTitle(f.c,first).status,'committed');
 let checks=0;const context={...f.c,authorized:()=>++checks!==4};
 assert.equal(p.readStoredSessionTitle(context).status,'unavailable');assert.equal(f.writes(),1);
});
