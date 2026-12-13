import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createSessionPreferences} from '../../plugins/ai-chat/session-preferences.ts';
const scope='a'.repeat(64),other='b'.repeat(64),data='aaaaaaaa-bbbb-4ccc-8ddd-000000000001',a='aaaaaaaa-bbbb-4ccc-8ddd-000000000002',b='aaaaaaaa-bbbb-4ccc-8ddd-000000000003';
test('AIUX05-P01 model and recent scoped hints survive fresh instance, no cross-project or denied rows',()=>{
 const m=new Map<string,string>(),storage={getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);}};
 const p=createSessionPreferences(storage);
 p.setModel(scope,'p',data,a,'model-a');p.setModel(scope,'p',data,b,'model-b');
 p.visit(scope,'p',data,b,[a,b]);p.visit(scope,'p',data,a,[a,b]);p.visit(scope,'p',data,'foreign',[a,b]);
 p.setModel(scope,'p',data,b,'');
 const q=createSessionPreferences(storage);
 assert.equal(q.model(scope,'p',data,a),'model-a');assert.equal(q.model(scope,'p',data,b),'');
 assert.equal(q.model(other,'p',data,a),undefined);assert.equal(q.model(scope,'other',data,a),undefined);
 assert.deepEqual(q.recent(scope,'p',data,[a,b]),[a,b]);assert.deepEqual(q.recent(scope,'p',data,[b]),[b]);
 assert.ok([...m.keys()].every(k=>k.startsWith('ws:ai-chat:session:v2:')));
 assert.ok(!JSON.stringify([...m.values()]).includes('foreign'));
});
test('AIUX05-P02 malformed stored data rejected, memory-only fallback does not write unconfirmed scope',()=>{
 const m=new Map<string,string>([['ws:ai-chat:session:v2:'+scope,JSON.stringify([{projectId:'p',projectDataId:data,sessionId:a,model:'model-a',visited:true,secret:'no'}])]]);
 const storage={getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);}};
 const p=createSessionPreferences(storage);assert.equal(p.model(scope,'p',data,a),undefined);
 p.setModel(undefined,'p',data,a,'model-b');assert.equal(p.model(undefined,'p',data,a),'model-b');assert.equal(m.size,1);
});
