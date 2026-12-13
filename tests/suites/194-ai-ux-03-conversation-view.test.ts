import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {parseAiTurnHistory,legacyAiTurnHistory,type AiTurnHistory} from '../../packages/contracts/ai-turn-view.ts';
type Pending={baseRevision:number;requestId?:string;content:string;userCommitted:boolean;partial:string;phase:'streaming'|'unconfirmed';selectedModel?:{profileId:string;label:string;wireModel:string}};
type Msg={role:string;content:string;label:string;chars:number;at?:string;profileId?:string;wireModel?:string;confirmed:boolean;revision?:number};
type Row={key:string;status:string;user?:Msg;assistant?:Msg};
type View={buildConversationRows(h:AiTurnHistory,p?:Pending|null):readonly Row[];isNearConversationBottom(top:number,height:number,scrollHeight:number,threshold?:number):boolean};
type Markdown={safeChatHref(raw:string):string|null;parseChatMarkdown(source:string):readonly {kind:string;[key:string]:unknown}[]};
async function view():Promise<View>{
 const path=new URL('../../plugins/ai-chat/conversation-view.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-03 expected missing conversation-view module');
 return import(path.href) as Promise<View>;
}
async function markdown():Promise<Markdown>{
 const path=new URL('../../plugins/ai-chat/chat-markdown.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-03 expected missing chat-markdown module');
 return import(path.href) as Promise<Markdown>;
}
const turnId='aaaaaaaa-bbbb-4ccc-8ddd-000000000001',other='aaaaaaaa-bbbb-4ccc-8ddd-000000000002';
const model={profileId:'model-a',label:'Historical model',wireModel:'wire-a'},at='2026-12-13T01:00:00.000Z';
const user=(revision:number,id:string,content:string)=>({revision,role:'user',content,chars:Array.from(content).length,metadataState:'recorded',turnId:id,at,model,displayName:'历史用户'});
const assistant=(revision:number,id:string,content:string)=>({revision,role:'assistant',content,chars:Array.from(content).length,metadataState:'recorded',turnId:id,at,model});
const history=()=>parseAiTurnHistory({revision:3,turns:[{turnId,status:'failed',user:user(1,turnId,'失败😀')},{turnId:other,status:'completed',user:user(2,other,'第二次'),assistant:assistant(3,other,'完成😀')}]});
test('AIUX03-L01 preserve actual groups, statuses, source identities, time and codepoint count',async()=>{
 const v=await view(),h=history(),before=JSON.stringify(h),r=v.buildConversationRows(h);
 assert.equal(r.length,2);assert.equal(r[0].status,'failed');assert.equal(r[0].assistant,undefined);
 assert.equal(r[1].status,'completed');assert.equal(r[1].user?.label,'历史用户');assert.equal(r[1].assistant?.label,'Historical model');
 assert.equal(r[1].assistant?.profileId,'model-a');assert.equal(r[1].assistant?.wireModel,'wire-a');
 assert.equal(r[1].assistant?.at,at);assert.equal(r[1].assistant?.chars,3);assert.equal(r[1].assistant?.confirmed,true);
 assert.equal(JSON.stringify(h),before);
});
test('AIUX03-L02 legacy user/assistant never guessed into a pair and old time is not invented',async()=>{
 const v=await view(),h=legacyAiTurnHistory([{role:'user',content:'old😀'},{role:'assistant',content:'old reply'}]),r=v.buildConversationRows(h);
 assert.equal(r.length,2);assert.deepEqual(r.map(x=>x.status),['legacy','legacy']);
 assert.equal(r[0].assistant,undefined);assert.equal(r[1].user,undefined);
 assert.equal(r[0].user?.chars,4);assert.equal(r[0].user?.at,undefined);
 assert.equal(r[1].assistant?.label,'AI · 模型未记录');assert.equal(r[1].assistant?.profileId,undefined);
});
test('AIUX03-L03 duplicate unknown turn identity cannot collide in row keys or be paired',async()=>{
 const v=await view(),h=parseAiTurnHistory({revision:2,turns:[{turnId,status:'unknown',user:user(1,turnId,'one')},{turnId,status:'unknown',user:user(2,turnId,'two')}]}),r=v.buildConversationRows(h);
 assert.equal(r.length,2);assert.notEqual(r[0].key,r[1].key);assert.ok(r.every(x=>!x.assistant));
 assert.deepEqual(r.map(x=>x.key),v.buildConversationRows(h).map(x=>x.key));
});
test('AIUX03-L04 transient streaming only after user commit, counts visible text, no fabricated identity or time',async()=>{
 const v=await view(),h=history(),p:Pending={baseRevision:3,requestId:turnId,content:'本次😀',userCommitted:false,partial:'回应😀',phase:'streaming',selectedModel:{profileId:'selected',label:'Selected',wireModel:'selected-wire'}};
 assert.equal(v.buildConversationRows(h,p).length,2);
 const r=v.buildConversationRows(h,{...p,userCommitted:true});
 assert.equal(r.length,3);const last=r[2];assert.equal(last.status,'streaming');assert.equal(last.user?.chars,3);assert.equal(last.assistant?.chars,3);
 assert.equal(last.user?.confirmed,false);assert.equal(last.assistant?.confirmed,false);
 assert.equal(last.user?.at,undefined);assert.equal(last.assistant?.at,undefined);
 assert.equal(last.assistant?.label,'Selected · 所选模型');assert.equal(last.assistant?.profileId,undefined);
 const u=v.buildConversationRows(h,{...p,userCommitted:true,phase:'unconfirmed'})[2];assert.equal(u.status,'unconfirmed');
 assert.equal(v.buildConversationRows(h,{...p,userCommitted:true,baseRevision:2}).length,2);
});
test('AIUX03-L05 follow-bottom threshold uses finite bounded geometry and user distance',async()=>{
 const v=await view();
 assert.equal(v.isNearConversationBottom(950,50,1000),true);
 assert.equal(v.isNearConversationBottom(902,50,1000),true);
 assert.equal(v.isNearConversationBottom(901,50,1000),false);
 assert.equal(v.isNearConversationBottom(0,500,100),true);
 assert.equal(v.isNearConversationBottom(1000.5,50,1000),true);
 assert.equal(v.isNearConversationBottom(NaN,50,1000),false);
 assert.equal(v.isNearConversationBottom(0,-1,1000),false);
});
test('AIUX03-L06 only explicit absolute HTTP(S) links allowed; no ambient host path or credentials',async()=>{
 const p=await markdown();
 assert.equal(p.safeChatHref('https://example.test/path?q=1'),'https://example.test/path?q=1');
 assert.equal(p.safeChatHref('http://example.test/'),'http://example.test/');
 for(const x of ['/api/session-token','//evil.test','javascript:alert(1)','data:text/html,x','file:///C:/x','mailto:a@b.test','https://a:b@example.test','https://example.test\\evil','https://example.test/\nfoo',' https://example.test/ '])assert.equal(p.safeChatHref(x),null);
});
test('AIUX03-L07 Markdown supports basic structures and never outputs active image or unsafe link AST',async()=>{
 const p=await markdown(),raw=['# Title','', '**bold** and [safe](https://example.test/) [bad](/api/session-token)','', '- first','- second','','| A | B |','| --- | --- |','| 1 | 2 |','','\x60\x60\x60js','console.log(1)','\x60\x60\x60','','<script>alert(1)</script>','![remote](https://example.test/image.png)'].join('\n');
 const r=p.parseChatMarkdown(raw),s=JSON.stringify(r);
 for(const kind of ['heading','paragraph','list','table','code'])assert.ok(r.some(b=>b.kind===kind));
 assert.ok(s.includes('"href":"https://example.test/"'));assert.ok(!s.includes('"href":"/api/session-token"'));assert.ok(!s.includes('"href":"https://example.test/image.png"'));
 assert.ok(s.includes('<script>alert(1)</script>'));assert.ok(s.includes('console.log(1)'));
});

test('AIUX03-L08 oversized Markdown remains exact inert plaintext',async()=>{
 const p=await markdown(),raw='[link](https://example.test/)'+ 'x'.repeat(33000);
 const rows=p.parseChatMarkdown(raw);
 assert.deepEqual(rows,[{kind:'paragraph',inlines:[{kind:'text',value:raw}]}]);
});
