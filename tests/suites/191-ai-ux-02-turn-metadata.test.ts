import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {planSessionAppend,recoverSession,type SessionScope,type SessionMessage} from '../../packages/storage/ai-session-transaction.ts';

type Commit={digest:string;revision:number;message:SessionMessage};
type Model={profileId:string;label:string;wireModel:string};
type Meta={turnId:string;role:'user';displayName:string;model:Model;at:string;chars:number}|{turnId:string;role:'assistant';userDigest:string;model:Model;at:string;chars:number};
type Terminal={turnId:string;status:'failed'|'cancelled'|'unconfirmed';at:string;stage:'model'|'assistant-append'|'cancel';code?:string};
type Turn={turnId:string|null;status:'completed'|'failed'|'cancelled'|'unconfirmed'|'unknown'|'legacy';user?:{commit:Commit;metadata:Meta|null};assistant?:{commit:Commit;metadata:Meta|null}};
type Port={
 messageMetadataName(digest:string):string|null;terminalMetadataName(digest:string):string|null;
 encodeMessageMetadata(scope:SessionScope,c:Commit,m:unknown):string|null;
 decodeMessageMetadata(scope:SessionScope,c:Commit,raw:string):Meta|null;
 encodeTerminalMetadata(scope:SessionScope,c:Commit,m:unknown):string|null;
 decodeTerminalMetadata(scope:SessionScope,c:Commit,raw:string):Terminal|null;
 projectCommittedTurns(scope:SessionScope,commits:readonly Commit[],read:(name:string)=>string|null):readonly Turn[];
};
async function port():Promise<Port>{
 const url=new URL('../../packages/storage/ai-turn-metadata.ts',import.meta.url);
 assert.ok(existsSync(url),'AI-UX-02 expected missing production module: ai-turn-metadata.ts');
 return import(url.href) as Promise<Port>;
}
const id=(n:number)=>'aaaaaaaa-bbbb-4ccc-8ddd-'+String(n).padStart(12,'0');
const scope={projectDataId:id(900),sessionId:id(901)},other={...scope,sessionId:id(902)};
const at='2026-12-13T01:00:00.000Z',later='2026-12-13T01:00:01.000Z';
const A={profileId:'agnes',label:'Agnes',wireModel:'agnes-v1'},B={profileId:'other',label:'Other',wireModel:'model-b'};
function ledger(){
 const fragments=new Map<string,string>(),commits:Commit[]=[];let head:string|null=null;
 const append=(role:SessionMessage['role'],content:string)=>{
  const message={role,content},plan=planSessionAppend(scope,head,d=>fragments.get(d)??null,{mutationId:id(commits.length+1),expectedHead:head,message});
  assert.equal(plan.status,'prepared');if(plan.status!=='prepared')throw Error('fixture');
  fragments.set(plan.digest,plan.segment);head=plan.digest;
  const c={digest:plan.digest,revision:plan.revision,message};commits.push(c);return c;
 };
 return {fragments,commits,append,recover:()=>recoverSession(scope,head,d=>fragments.get(d)??null)};
}
const user=(c:Commit,n:number,model=A):Meta=>({turnId:id(n),role:'user',displayName:'鱼玖',model,at,chars:Array.from(c.message.content).length});
const assistant=(c:Commit,u:Commit,n:number,model=A):Meta=>({turnId:id(n),role:'assistant',userDigest:u.digest,model,at:later,chars:Array.from(c.message.content).length});
function side(p:Port){
 const files=new Map<string,string>(),reads:string[]=[];
 return {files,reads,read:(name:string)=>{reads.push(name);return files.get(name)??null;},
  message(c:Commit,m:Meta){const name=p.messageMetadataName(c.digest),raw=p.encodeMessageMetadata(scope,c,m);assert.ok(name&&raw);files.set(name,raw);},
  terminal(c:Commit,t:Terminal){const name=p.terminalMetadataName(c.digest),raw=p.encodeTerminalMetadata(scope,c,t);assert.ok(name&&raw);files.set(name,raw);}
 };
}
test('AIUX02-P01 deterministic bounded attachment names and exact scope/digest/role binding',async()=>{
 const p=await port(),l=ledger(),a=l.append('user','你好😀'),b=l.append('user','other'),meta=user(a,101);
 assert.equal(p.messageMetadataName(a.digest),'turn-message-'+a.digest+'.json');
 assert.equal(p.terminalMetadataName(a.digest),'turn-end-'+a.digest+'.json');
 for(const x of ['../x','a'.repeat(63),'A'.repeat(64),'a'.repeat(65),'']){assert.equal(p.messageMetadataName(x),null);assert.equal(p.terminalMetadataName(x),null);}
 const raw=p.encodeMessageMetadata(scope,a,meta);assert.ok(raw);
 assert.deepEqual(p.decodeMessageMetadata(scope,a,raw),meta);
 assert.equal(p.decodeMessageMetadata(other,a,raw),null);
 assert.equal(p.decodeMessageMetadata(scope,b,raw),null);
 assert.equal(p.decodeMessageMetadata(scope,{...a,revision:2},raw),null);
 assert.equal(p.decodeMessageMetadata(scope,{...a,message:{role:'assistant',content:a.message.content}},raw),null);
});
test('AIUX02-P02 strict canonical metadata, codepoint count, UTC, bounded and no extra fields',async()=>{
 const p=await port(),l=ledger(),a=l.append('user','A😀中'),m=user(a,101);
 assert.equal(m.chars,3);
 for(const v of [{...m,chars:4},{...m,at:'2026-12-13'},{...m,turnId:'bad'},{...m,displayName:'x'.repeat(65)},{...m,displayName:'  '},{...m,displayName:'bad\ud800'},{...m,model:{...A,credential:'private'}},{...m,actorId:'private'},Object.defineProperty({...m},'displayName',{get(){throw Error('private');}})]){
  assert.equal(p.encodeMessageMetadata(scope,a,v),null);
 }
 const raw=p.encodeMessageMetadata(scope,a,m);assert.ok(raw);
 assert.equal(p.decodeMessageMetadata(scope,a,raw+'\n'),null);
 assert.equal(p.decodeMessageMetadata(scope,a,' '.repeat(4097)),null);
 assert.equal(p.decodeMessageMetadata(scope,a,raw.replace('"version":1','"version":1,"version":1')),null);
});
test('AIUX02-P03 V1 canonical bytes and rollback append unchanged; unknown historical identity',async()=>{
 const p=await port(),l=ledger(),old=l.append('user','old'),reply=l.append('assistant','old reply'),before=[...l.fragments];
 const s=side(p),fresh=l.append('user','new');s.message(fresh,user(fresh,101));
 const actual=l.fragments.get(old.digest)!;assert.equal(createHash('sha256').update(actual).digest('hex'),old.digest);
 assert.deepEqual([...l.fragments].slice(0,2),before);
 const recovered=l.recover();assert.equal(recovered.status,'ready');
 if(recovered.status==='ready')assert.deepEqual(recovered.messages,[old.message,reply.message,fresh.message]);
 const rollback=l.append('assistant','written by V1');
 const turns=p.projectCommittedTurns(scope,l.commits,s.read);
 assert.equal(turns.length,4);
 assert.deepEqual(turns.map(t=>t.status),['legacy','legacy','unknown','legacy']);
 assert.equal(turns[0].user?.metadata,null);assert.equal(turns[1].assistant?.metadata,null);
 assert.equal(turns[3].assistant?.commit.digest,rollback.digest);
 assert.deepEqual([...l.fragments].slice(0,2),before);
});
test('AIUX02-P04 explicit user digest and turn ID; actual model snapshots do not follow selection',async()=>{
 const p=await port(),l=ledger(),s=side(p);
 const a=l.append('user','one'),b=l.append('assistant','reply one'),c=l.append('user','two'),d=l.append('assistant','reply two');
 s.message(a,user(a,101,A));s.message(b,assistant(b,a,101,A));s.message(c,user(c,102,B));s.message(d,assistant(d,c,102,B));
 const t=p.projectCommittedTurns(scope,l.commits,s.read);
 assert.deepEqual(t.map(x=>[x.turnId,x.status,x.assistant?.metadata?.model.wireModel]),[[id(101),'completed','agnes-v1'],[id(102),'completed','model-b']]);
 assert.equal(t[0].user?.metadata?.model.label,'Agnes');
 assert.equal(t[1].user?.metadata?.model.label,'Other');
});
test('AIUX02-P05 orphan and mismatched assistant never pair; failed/cancelled user retained',async()=>{
 const p=await port(),l=ledger(),s=side(p);
 const a=l.append('user','one'),b=l.append('user','two'),c=l.append('assistant','wrong turn');
 s.message(a,user(a,101));s.message(b,user(b,102));s.message(c,assistant(c,a,101));
 s.terminal(a,{turnId:id(101),status:'failed',at:later,stage:'model',code:'provider'});
 s.terminal(b,{turnId:id(102),status:'cancelled',at:later,stage:'cancel'});
 const orphan={digest:'f'.repeat(64),revision:4,message:{role:'user' as const,content:'orphan'}};
 s.message(orphan,user(orphan,103));
 const t=p.projectCommittedTurns(scope,l.commits,s.read);
 assert.equal(t.length,3);assert.deepEqual(t.map(x=>x.status),['failed','cancelled','unknown']);
 assert.equal(t[0].assistant,undefined);assert.equal(t[1].assistant,undefined);assert.equal(t[2].assistant?.commit.digest,c.digest);
 assert.ok(!s.reads.includes(p.messageMetadataName(orphan.digest)!));
});
test('AIUX02-P06 broken or unavailable attachments never hide committed V1 content',async()=>{
 const p=await port(),l=ledger(),s=side(p),a=l.append('user','private original'),b=l.append('assistant','original reply');
 s.message(a,user(a,101));s.message(b,assistant(b,a,101));
 s.files.set(p.messageMetadataName(a.digest)!,'{broken');
 const t=p.projectCommittedTurns(scope,l.commits,name=>{if(name===p.messageMetadataName(b.digest))throw Error('read failed');return s.read(name);});
 assert.equal(t.length,2);assert.equal(t[0].user?.commit.message.content,'private original');assert.equal(t[1].assistant?.commit.message.content,'original reply');
 assert.equal(t[0].user?.metadata,null);assert.equal(t[1].assistant?.metadata,null);
 assert.ok(t.every(x=>x.status!=='completed'));
});
test('AIUX02-P07 terminal validation and real committed assistant overrides uncertain receipt',async()=>{
 const p=await port(),l=ledger(),s=side(p),a=l.append('user','one'),b=l.append('assistant','confirmed');
 const term:Terminal={turnId:id(101),status:'unconfirmed',at:later,stage:'assistant-append',code:'unknown'};
 const raw=p.encodeTerminalMetadata(scope,a,term);assert.ok(raw);
 assert.deepEqual(p.decodeTerminalMetadata(scope,a,raw),term);assert.equal(p.decodeTerminalMetadata(other,a,raw),null);
 assert.equal(p.decodeTerminalMetadata(scope,b,raw),null);
 assert.equal(p.encodeTerminalMetadata(scope,a,{...term,status:'completed'}),null);
 assert.equal(p.encodeTerminalMetadata(scope,a,{...term,content:'partial'}),null);
 s.message(a,user(a,101));s.message(b,assistant(b,a,101));s.terminal(a,term);
 assert.equal(p.projectCommittedTurns(scope,l.commits.slice(0,1),s.read)[0].status,'unconfirmed');
 assert.equal(p.projectCommittedTurns(scope,l.commits,s.read)[0].status,'completed');
});

test('AIUX02-P08 duplicate turn identities and model mismatch cannot be paired',async()=>{
 const p=await port(),l=ledger(),s=side(p);
 const a=l.append('user','a'),b=l.append('assistant','b'),c=l.append('user','c'),d=l.append('assistant','d');
 s.message(a,user(a,101));s.message(b,assistant(b,a,101));s.message(c,user(c,101));s.message(d,assistant(d,c,101,B));
 s.terminal(a,{turnId:id(101),status:'failed',at:later,stage:'model',code:'provider'});
 const t=p.projectCommittedTurns(scope,l.commits,s.read);
 assert.equal(t.length,4);assert.ok(t.every(x=>x.status==='unknown'));
 assert.ok(t.every(x=>!(x.user&&x.assistant)));
 const l2=ledger(),s2=side(p),e=l2.append('user','e'),f=l2.append('assistant','f');
 s2.message(e,user(e,201,A));s2.message(f,assistant(f,e,201,B));
 assert.deepEqual(p.projectCommittedTurns(scope,l2.commits,s2.read).map(x=>x.status),['unknown','unknown']);
});
test('AIUX02-P09 bad chain rejected before metadata reads; valid missing and invalid are distinct',async()=>{
 const p=await port(),l=ledger(),s=side(p),a=l.append('user','a'),b=l.append('assistant','b');
 for(const rows of [[b,a],[a,a],[{...a,revision:2}]]){
  assert.throws(()=>p.projectCommittedTurns(scope,rows,s.read),/invalid committed chain/);
 }
 assert.equal(s.reads.length,0);
 s.files.set(p.messageMetadataName(b.digest)!,'invalid');
 assert.deepEqual(p.projectCommittedTurns(scope,l.commits,s.read).map(x=>x.status),['legacy','unknown']);
});
test('AIUX02-P10 metadata invalid terminal does not fabricate state; immutable projection',async()=>{
 const p=await port(),l=ledger(),s=side(p),a=l.append('user','a');
 s.message(a,user(a,101));
 s.terminal(a,{turnId:id(102),status:'failed',at:later,stage:'model',code:'provider'});
 const rows=p.projectCommittedTurns(scope,l.commits,s.read);
 assert.equal(rows[0].status,'unknown');
 assert.ok(Object.isFrozen(rows)&&Object.isFrozen(rows[0])&&Object.isFrozen(rows[0].user)&&Object.isFrozen(rows[0].user?.commit)&&Object.isFrozen(rows[0].user?.metadata));
 assert.equal(p.encodeTerminalMetadata(scope,a,{turnId:id(101),status:'cancelled',at:later,stage:'model'}),null);
 assert.equal(p.encodeTerminalMetadata(scope,a,{turnId:id(101),status:'failed',at:later,stage:'cancel'}),null);
});
