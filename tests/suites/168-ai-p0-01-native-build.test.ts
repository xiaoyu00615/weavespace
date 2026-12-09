/** AI-P0-01A: the single supported build command must produce both required Windows AI addons. */
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {test} from 'node:test';

const json=(path:string)=>JSON.parse(readFileSync(resolve(path),'utf8')) as Record<string,any>;

test('AI native build entrypoint builds the session store and credential vault',()=>{
 const scripts=json('package.json').scripts;
 assert.equal(scripts['build:ai-session-native'],'node tools/build-ai-session-native.mjs');
 assert.equal(scripts['build:ai-credential-native'],'node tools/build-ai-credential-native.mjs');
 assert.equal(scripts['build:ai-native'],'npm run build:ai-session-native && npm run build:ai-credential-native');
 assert.equal(existsSync(resolve('tools/build-ai-session-native.mjs')),true);
 assert.equal(existsSync(resolve('tools/build-ai-credential-native.mjs')),true);
 const session=json('packages/storage/native/windows/binding.gyp').targets;
 const vault=json('packages/ai/native/windows/binding.gyp').targets;
 assert.ok(session.some((target:any)=>target.target_name==='ai_session_native'));
 assert.ok(vault.some((target:any)=>target.target_name==='ai_credential_vault'));
});
