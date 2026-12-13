import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAiSelectionPreferences} from '../../plugins/ai-chat/selection-preferences.ts';
import {createAiWorkState} from '../../plugins/ai-chat/work-state.ts';
const scope='a'.repeat(64),other='b'.repeat(64),data='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222';
function fixture(){const values=new Map<string,string>();const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};return {values,storage};}
test('CFG07-01 model and session selection restored across independent plugin instances',()=>{
 const f=fixture(),a=createAiWorkState(()=>{},f.storage);
 a.rememberSelection('project',data,session,'model-b',scope);
 const b=createAiWorkState(()=>{},f.storage);
 assert.deepEqual(b.selection('project',data,[session],['model-a','model-b'],scope),{sessionId:session,profileId:'model-b'});
 assert.deepEqual(b.selection('project',data,[session],['model-a'],scope),{sessionId:session,profileId:''});
 assert.deepEqual(b.selection('project',data,[session],['model-a','model-b'],other),{sessionId:session,profileId:'model-a'});
 assert.deepEqual(b.selection('other-project',data,[session],['model-a','model-b'],scope),{sessionId:session,profileId:'model-a'});
 assert.deepEqual(b.selection('project',null,[],['model-a','model-b'],scope),{sessionId:'',profileId:'model-a'});
});
test('CFG07-02 no session yet, explicit empty model selection and invalid scope',()=>{
 const f=fixture(),a=createAiWorkState(()=>{},f.storage);
 a.rememberSelection('project',null,'','model-b',scope);
 assert.equal(createAiWorkState(()=>{},f.storage).selection('project',null,[],['model-a','model-b'],scope).profileId,'model-b');
 a.rememberSelection('project',null,'','',scope);
 assert.equal(createAiWorkState(()=>{},f.storage).selection('project',null,[],['model-a','model-b'],scope).profileId,'');
 const p=createAiSelectionPreferences(f.storage);
 p.write('untrusted','project',null,{sessionId:'',profileId:'model-b'});
 assert.equal(f.values.size,1);
});
test('CFG07-03 preferences contain only bounded nonsecret hints and reject malformed records',()=>{
 const f=fixture(),p=createAiSelectionPreferences(f.storage);
 for(let i=0;i<130;i++)p.write(scope,'project-'+i,data,{sessionId:session,profileId:'model-b'});
 const [k,v]=[...f.values.entries()][0];
 assert.equal(JSON.parse(v).length,128);
 assert.equal(p.read(scope,'project-0',data),undefined);
 assert.deepEqual(p.read(scope,'project-129',data),{sessionId:session,profileId:'model-b'});
 assert.deepEqual(Object.keys(JSON.parse(v)[0]).sort(),['profileId','projectDataId','projectId','sessionId']);
 f.values.set(k,JSON.stringify([{projectId:'project',projectDataId:data,sessionId:session,profileId:'model-b',apiKey:'fixture'}]));
 assert.equal(p.read(scope,'project',data),undefined);
 f.values.set(k,'not-json');assert.equal(p.read(scope,'project',data),undefined);
});
test('CFG07-04 storage failure does not block current in-memory selection',()=>{
 const storage={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}};
 const a=createAiWorkState(()=>{},storage);
 a.rememberSelection('project',data,session,'model-b',scope);
 assert.equal(a.selection('project',data,[session],['model-a','model-b'],scope).profileId,'model-b');
 assert.equal(createAiWorkState(()=>{},storage).selection('project',data,[session],['model-a','model-b'],scope).profileId,'model-a');
});
