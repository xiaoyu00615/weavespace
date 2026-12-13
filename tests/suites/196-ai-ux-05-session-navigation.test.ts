import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import type {AiProfile} from '../../packages/contracts/ai-client.ts';
type Title={sessionId:string;title:string};
type Row={sessionId:string;label:string;hint:string;recent:boolean};
type Nav={normalizeSessionTitle(v:unknown):string|null;buildSessionNavigation(ids:readonly string[],titles:readonly Title[],recent:readonly string[],query?:string):readonly Row[];filterModelNavigation(profiles:readonly AiProfile[],query?:string):readonly AiProfile[];selectSessionModel(saved:string|undefined,available:readonly string[],defaultId?:string):string;recentSessionIds(current:readonly string[],sessionId:string,allowed:readonly string[]):readonly string[]};
async function nav():Promise<Nav>{
 const path=new URL('../../plugins/ai-chat/session-navigation.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-05 expected missing session navigation module');
 return import(path.href) as Promise<Nav>;
}
const A='aaaaaaaa-bbbb-4ccc-8ddd-000000000001',B='bbbbbbbb-bbbb-4ccc-8ddd-000000000002',C='cccccccc-bbbb-4ccc-8ddd-000000000003',X='dddddddd-bbbb-4ccc-8ddd-000000000004';
test('AIUX05-N01 bounded Unicode titles normalized, invalid text rejected',async()=>{
 const p=await nav();
 assert.equal(p.normalizeSessionTitle('  项目设计😀  '),'项目设计😀');assert.equal(p.normalizeSessionTitle('Cafe\u0301'),'Café');
 assert.equal(p.normalizeSessionTitle('😀'.repeat(80)),'😀'.repeat(80));
 for(const v of [null,{},1,'','   ','bad\nline','bad\u0000','bad\u202e','bad\ud800','😀'.repeat(81)])assert.equal(p.normalizeSessionTitle(v),null);
});
test('AIUX05-N02 exact allowed session identities, same names distinguishable, unknown titles not adopted',async()=>{
 const p=await nav(),ids=[A,B,C],titles=[{sessionId:A,title:'同名'},{sessionId:B,title:'同名'},{sessionId:X,title:'private outside scope'}],recent=[B,X,A,B];
 const rows=p.buildSessionNavigation(ids,titles,recent);
 assert.deepEqual(rows.map(r=>r.sessionId),[B,A,C]);assert.deepEqual(rows.map(r=>r.label),['同名','同名','会话 · cccccccc']);
 assert.notEqual(rows[0].hint,rows[1].hint);assert.deepEqual(rows.map(r=>r.recent),[true,true,false]);
 assert.ok(!JSON.stringify(rows).includes('private outside scope'));
 assert.deepEqual(p.buildSessionNavigation([A,A],titles,recent),[]);
 assert.deepEqual(p.buildSessionNavigation([A,'foreign'],titles,recent),[]);
 const bad=p.buildSessionNavigation([A],[{sessionId:A,title:'one'},{sessionId:A,title:'two'}],[]);
 assert.equal(bad[0].label,'会话 · aaaaaaaa');
});
test('AIUX05-N03 search confirmed title and IDs, normalize width/case and all terms; no phantom rows',async()=>{
 const p=await nav(),titles=[{sessionId:A,title:'设计 Alpha'},{sessionId:B,title:'设计 Beta'}];
 assert.deepEqual(p.buildSessionNavigation([A,B,C],titles,[B], '设计 ＡＬＰＨＡ').map(x=>x.sessionId),[A]);
 assert.deepEqual(p.buildSessionNavigation([A,B,C],titles,[B],'bbbbbbbb').map(x=>x.sessionId),[B]);
 assert.deepEqual(p.buildSessionNavigation([A,B,C],titles,[B],'不存在'),[]);
 assert.deepEqual(p.buildSessionNavigation([A,B,C],titles,[B],'x'.repeat(129)),[]);
});
test('AIUX05-N04 provider/model identity not display names; bounded filtered exact options',async()=>{
 const p=await nav(),models:AiProfile[]=[
 {id:'one',label:'Same',model:'wire-a',providerId:'p1',providerName:'Provider A'},
 {id:'two',label:'Same',model:'wire-a',providerId:'p2',providerName:'Provider B'},
 {id:'three',label:'Other',model:'wire-b',providerId:'p2',providerName:'Provider B'}];
 assert.deepEqual(p.filterModelNavigation(models,'same').map(x=>x.id),['one','two']);
 assert.deepEqual(p.filterModelNavigation(models,'provider b wire-a').map(x=>x.id),['two']);
 assert.deepEqual(p.filterModelNavigation(models,'P2').map(x=>x.id),['two','three']);
 assert.deepEqual(p.filterModelNavigation([...models,{...models[0]}]),[]);
});
test('AIUX05-N05 saved unavailable model never falls back to another provider; new session default explicit',async()=>{
 const p=await nav(),ids=['one','two'];
 assert.equal(p.selectSessionModel('two',ids,'one'),'two');
 assert.equal(p.selectSessionModel('removed',ids,'one'),'');
 assert.equal(p.selectSessionModel('',ids,'one'),'');
 assert.equal(p.selectSessionModel(undefined,ids,'two'),'two');
 assert.equal(p.selectSessionModel(undefined,ids),'one');
 assert.equal(p.selectSessionModel(undefined,[]),'');
});
test('AIUX05-N06 recent IDs deduped, scope filtered and bounded, denied selection never added',async()=>{
 const p=await nav();assert.deepEqual(p.recentSessionIds([B,X,B,C],A,[A,B,C]),[A,B,C]);assert.deepEqual(p.recentSessionIds([B,X,B,C],X,[A,B,C]),[B,C]);
 const ids=Array.from({length:40},(_,i)=>'aaaaaaaa-bbbb-4ccc-8ddd-'+String(i).padStart(12,'0'));
 const recent=p.recentSessionIds(ids,ids[39],ids);
 assert.equal(recent.length,32);assert.equal(recent[0],ids[39]);assert.equal(new Set(recent).size,32);
});
