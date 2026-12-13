import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const json=(path:string)=>JSON.parse(readFileSync(new URL('../../'+path,import.meta.url),'utf8'));
test('VERSION-01 root, Shell, Host and both lockfile root records share one candidate version',()=>{
 const root=json('package.json'),shell=json('apps/shell/package.json'),host=json('apps/server/package.json');
 assert.match(root.version,/^\d+\.\d+\.\d+-rc\.\d+$/,'personal development metadata remains a release candidate');
 for(const p of [shell,host])assert.equal(p.version,root.version);
 for(const [pkg,path] of [[root,'package-lock.json'],[shell,'apps/shell/package-lock.json']] as const){
  const lock=json(path);assert.equal(lock.version,pkg.version);assert.equal(lock.packages[''].version,pkg.version);
  assert.equal(lock.name,pkg.name);assert.equal(lock.packages[''].name,pkg.name);
  for(const key of ['dependencies','devDependencies'])assert.deepEqual(lock.packages[''][key]??{},pkg[key]??{});
 }
});
