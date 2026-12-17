// Fetch exact pinned registry tarballs as inert bytes; never run package scripts.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const lock=JSON.parse(await readFile(new URL('./package-lock.json',import.meta.url),'utf8'));
const evidence=process.env.SPIKE_EVIDENCE;
assert.ok(evidence);
await mkdir(evidence,{recursive:true});
const records=[];
for(const [path,pkg] of Object.entries(lock.packages)){
  if(!path)continue;
  assert.ok(pkg.resolved.startsWith('https://registry.npmjs.org/'));
  assert.match(pkg.integrity,/^sha512-/);
  const res=await fetch(pkg.resolved,{redirect:'error',signal:AbortSignal.timeout(60000)});
  assert.equal(res.status,200);
  const bytes=Buffer.from(await res.arrayBuffer());
  const integrity='sha512-'+createHash('sha512').update(bytes).digest('base64');
  assert.equal(integrity,pkg.integrity,path+' tarball integrity mismatch');
  const name=path.slice('node_modules/'.length);
  const metadata=await fetch('https://registry.npmjs.org/'+encodeURIComponent(name)+'/'+pkg.version,{redirect:'error',signal:AbortSignal.timeout(30000)});
  assert.equal(metadata.status,200);
  const m=await metadata.json();
  assert.equal(m.name,name);assert.equal(m.version,pkg.version);
  assert.equal(m.dist.integrity,pkg.integrity);assert.equal(m.license,pkg.license);
  records.push({name,version:pkg.version,bytes:bytes.length,integrity,license:m.license,repository:m.repository??null,gitHead:m.gitHead??null,
    signatures:m.dist.signatures??null,attestations:m.dist.attestations??null,scripts:m.scripts??{},optionalDependencies:m.optionalDependencies??{}});
  console.log('TARBALL PASS',name,pkg.version);
}
assert.equal(records.length,7);
await writeFile(join(evidence,'tarball-inventory.json'),JSON.stringify(records,null,2));
