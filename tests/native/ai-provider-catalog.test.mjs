import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAiEndpoint,parseAiCatalog} from '../../packages/contracts/ai-model-catalog.ts';
import {createGlobalModelConfig} from '../../packages/ai/global-model-config.ts';
const p={id:'one',label:'Example',model:'model-id',endpoint:'https://provider.example/v1/chat/completions'};
test('CAT01 normalizes base URL without duplicate completion path',()=>{
 assert.equal(normalizeAiEndpoint('https://provider.example/v1/','base'),p.endpoint);
 assert.equal(normalizeAiEndpoint(p.endpoint,'base'),p.endpoint);
 assert.equal(normalizeAiEndpoint(p.endpoint,'full'),p.endpoint);
 assert.equal(normalizeAiEndpoint('https://provider.example','base'),'https://provider.example/chat/completions');
 assert.throws(()=>normalizeAiEndpoint('https://provider.example/v1','full'));
});
test('CAT02 rejects credentials, query, fragments, malformed scheme and non-HTTPS',()=>{
 for(const endpoint of ['http://provider.example/v1/chat/completions','https://user:pass@provider.example/v1/chat/completions','https://@provider.example/v1/chat/completions',p.endpoint+'?token=x',p.endpoint+'?',p.endpoint+'#',p.endpoint+'#fragment','https:provider.example/v1/chat/completions',' '+p.endpoint,p.endpoint+'\n','https://provider.example\\v1/chat/completions']){
  assert.throws(()=>normalizeAiEndpoint(endpoint,'full'),undefined,endpoint);
 }
 assert.throws(()=>parseAiCatalog([{...p,apiKey:'synthetic'}]));
 assert.throws(()=>parseAiCatalog([p,p]));
 assert.throws(()=>parseAiCatalog([{...p,label:' '}]));
 assert.throws(()=>parseAiCatalog([{...p,model:' '}]));
 assert.throws(()=>parseAiCatalog(Array.from({length:33},(_,i)=>({...p,id:'p'+i}))));
 assert.deepEqual(parseAiCatalog([p]),[p]);
 assert.equal(Object.isFrozen(parseAiCatalog([p])[0]),true);
});
test('CAT03 metadata is permission-gated and does not read credentials or invoke transport',()=>{
 let reads=0,fetches=0;
 const s=createGlobalModelConfig({catalog:[p],vault:{read(){reads++;return 'synthetic';},write(){throw Error('unexpected');},remove(){throw Error('unexpected');}},canUse:a=>a==='owner'||a==='reader',canManage:a=>a==='owner',fetcher:async()=>{fetches++;throw Error('unexpected');}});
 assert.deepEqual(s.catalogFor('owner'),[p]);
 assert.deepEqual(s.catalogFor('reader'),[]);
 assert.deepEqual(s.catalogFor('foreign'),[]);
 assert.deepEqual(s.list('owner'),[{id:p.id,label:p.label,model:p.model}]);
 assert.equal(reads,0);assert.equal(fetches,0);
});
