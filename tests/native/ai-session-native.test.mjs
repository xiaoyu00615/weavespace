import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,lstatSync,realpathSync,linkSync,symlinkSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const require=createRequire(import.meta.url);
const native=require(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
// Canonicalize the CI-owned fixture parent only, never the tested user path.
const ownedTemp=realpathSync.native(tmpdir());
console.log(JSON.stringify({fixtureTemp:tmpdir(),canonicalFixtureTemp:ownedTemp,platform:process.platform}));
const denied=(fn)=>{try{fn();return false}catch(e){return ['EPERM','EACCES','EBUSY'].includes(e.code)}};
test('N01 native root/child handles expose exact NTFS identity and pin names',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-'));const root=join(base,'root'),owner=join(root,'.weavespace');let rh,oh;
 try{mkdirSync(root);mkdirSync(owner);rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');const r=native.getInfo(rh),s=lstatSync(root,{bigint:true});
 assert.equal(r.isDirectory,true);assert.equal(r.isReparsePoint,false);assert.equal(r.volumeSerial,String(s.dev));assert.equal(r.fileIndex,String(s.ino));assert.equal(r.birthtimeNs,String(s.birthtimeNs));
 assert.equal(denied(()=>renameSync(owner,owner+'.moved')),true);assert.equal(denied(()=>renameSync(root,root+'.moved')),true);
 }finally{if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});
test('N02 relative exclusive create, flush, handle identity and no-replace publication',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-'));const root=join(base,'root'),owner=join(root,'.weavespace');let rh,oh,fh;
 try{mkdirSync(root);mkdirSync(owner);rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');const bytes=Buffer.from('immutable session segment\\n','utf8');fh=native.createFile(oh,'stage-one.tmp',bytes);
 const info=native.getInfo(fh);assert.equal(info.isDirectory,false);assert.equal(info.isReparsePoint,false);assert.equal(info.links,1);assert.equal(info.size,String(bytes.length));assert.throws(()=>native.createFile(oh,'stage-one.tmp',bytes),{code:'EEXIST'});
 assert.equal(native.publishNoReplace(oh,fh,'commit-000001.json'),true);native.close(fh);fh=undefined;assert.equal(existsSync(join(owner,'stage-one.tmp')),false);assert.deepEqual(native.readFile(oh,'commit-000001.json',409600),bytes);
 }finally{if(fh)native.close(fh);if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});
test('N03 existing regular and hardlink targets cannot be replaced; staged file remains owned',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-'));const root=join(base,'root'),owner=join(root,'.weavespace'),outside=join(base,'outside');let rh,oh,fh;
 try{mkdirSync(root);mkdirSync(owner);writeFileSync(outside,'FOREIGN');writeFileSync(join(owner,'regular'),'FOREIGN');linkSync(outside,join(owner,'hard'));rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');
 for(const target of ['regular','hard']){fh=native.createFile(oh,'stage-'+target+'.tmp',Buffer.from('OURS'));assert.throws(()=>native.publishNoReplace(oh,fh,target),{code:'EEXIST'});assert.equal(readFileSync(join(owner,target),'utf8'),'FOREIGN');assert.equal(native.getInfo(fh).size,'4');native.close(fh);fh=undefined;assert.deepEqual(native.readFile(oh,'stage-'+target+'.tmp',100),Buffer.from('OURS'));}
 assert.equal(readFileSync(outside,'utf8'),'FOREIGN');
 }finally{if(fh)native.close(fh);if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});
test('N04 junctions and invalid path components fail closed',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-'));const root=join(base,'root'),owner=join(root,'.weavespace'),outside=join(base,'outside');let rh,oh;
 try{mkdirSync(root);mkdirSync(owner);mkdirSync(outside);writeFileSync(join(outside,'sentinel'),'FOREIGN');symlinkSync(outside,join(owner,'junction'),'junction');rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');
 assert.throws(()=>native.openChildDirectory(oh,'junction'),{code:'ERR_UNSAFE_ENTRY'});assert.throws(()=>native.openChildDirectory(oh,'..'),{code:'EINVAL'});assert.throws(()=>native.createFile(oh,'bad/name',Buffer.from('x')),{code:'EINVAL'});assert.throws(()=>native.publishNoReplace(oh,{},'../outside'),{code:'EINVAL'});assert.equal(readFileSync(join(outside,'sentinel'),'utf8'),'FOREIGN');
 }finally{if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});
test('N05 staged file discard is handle-bound and cannot discard after publication attempt',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-'));const root=join(base,'root'),owner=join(root,'.weavespace');let rh,oh,fh;
 try{mkdirSync(root);mkdirSync(owner);rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');fh=native.createFile(oh,'stage-discard.tmp',Buffer.from('OURS'));assert.equal(native.discardStagedFile(fh),true);native.close(fh);fh=undefined;assert.equal(existsSync(join(owner,'stage-discard.tmp')),false);
 fh=native.createFile(oh,'stage-retain.tmp',Buffer.from('OURS'));writeFileSync(join(owner,'collision'),'FOREIGN');assert.throws(()=>native.publishNoReplace(oh,fh,'collision'),{code:'EEXIST'});assert.throws(()=>native.discardStagedFile(fh),{code:'ERR_TRANSACTION_STATE'});native.close(fh);fh=undefined;assert.equal(readFileSync(join(owner,'collision'),'utf8'),'FOREIGN');
 }finally{if(fh)native.close(fh);if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});

/** RED: production boundary must reject intermediate reparse traversal, not only the leaf. */
test('R01 absolute acquisition rejects an actual intermediate junction',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-r1-'));const outside=join(base,'outside'),alias=join(base,'alias'),child=join(outside,'child');let h;
 try{mkdirSync(outside);mkdirSync(child);writeFileSync(join(child,'sentinel'),'FOREIGN');symlinkSync(outside,alias,'junction');
 assert.equal(lstatSync(alias).isSymbolicLink(),true);
 // Positive control on the ordinary path prevents a globally rejecting backend
 // from falsely passing the junction negative control.
 h=native.openDirectory(child);assert.equal(native.getInfo(h).isDirectory,true);native.close(h);h=undefined;
 assert.throws(()=>{h=native.openDirectory(join(alias,'child'));},{code:'ERR_UNSAFE_ENTRY',message:'not an ordinary directory'});
 assert.equal(readFileSync(join(child,'sentinel'),'utf8'),'FOREIGN');
 }finally{if(h)native.close(h);rmSync(base,{recursive:true,force:true});}
});
/** Reject ambiguous Win32 spellings before any I/O, even for absent names. */
for(const suffix of ['.',' ']){
 test('R02 relative directory rejects trailing '+JSON.stringify(suffix),()=>{
  const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-r2-'));let h,child;
  try{mkdirSync(join(base,'ordinary'));h=native.openDirectory(base);
  assert.throws(()=>{child=native.openChildDirectory(h,'ordinary'+suffix);},{code:'EINVAL'});
  }finally{if(child)native.close(child);if(h)native.close(h);rmSync(base,{recursive:true,force:true});}
 });
 test('R03 relative read rejects trailing '+JSON.stringify(suffix),()=>{
  const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-r3-'));let h;
  try{writeFileSync(join(base,'ordinary'),'FOREIGN');h=native.openDirectory(base);
  assert.throws(()=>native.readFile(h,'ordinary'+suffix,100),{code:'EINVAL'});
  assert.equal(readFileSync(join(base,'ordinary'),'utf8'),'FOREIGN');
  }finally{if(h)native.close(h);rmSync(base,{recursive:true,force:true});}
 });
}

test('R04 closing ancestor token revokes token but retains chain for live child',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-r4-'));const root=join(base,'root'),owner=join(root,'.weavespace');let rh,oh,fh;
 try{mkdirSync(root);mkdirSync(owner);rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');
  native.close(rh);assert.throws(()=>native.getInfo(rh),{code:'ERR_HANDLE_CLOSED'});
  assert.equal(denied(()=>renameSync(root,root+'.moved')),true);
  fh=native.createFile(oh,'stage-r4.tmp',Buffer.from('OURS'));
  assert.equal(native.publishNoReplace(oh,fh,'commit-r4.json'),true);native.close(fh);fh=undefined;
  assert.deepEqual(native.readFile(oh,'commit-r4.json',100),Buffer.from('OURS'));
  native.close(oh);oh=undefined;renameSync(root,root+'.moved');renameSync(root+'.moved',root);
 }finally{if(fh)native.close(fh);if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});
test('R05 stage retains ancestor chain and cannot publish with reopened parent token',()=>{
 const base=mkdtempSync(join(ownedTemp,'ws-ai-addon-r5-'));const root=join(base,'root'),owner=join(root,'.weavespace');let rh,oh,fh,other;
 try{mkdirSync(root);mkdirSync(owner);rh=native.openDirectory(root);oh=native.openChildDirectory(rh,'.weavespace');
  fh=native.createFile(oh,'stage-r5.tmp',Buffer.from('OURS'));native.close(oh);native.close(rh);
  assert.equal(denied(()=>renameSync(root,root+'.moved')),true);
  other=native.openDirectory(owner);
  assert.throws(()=>native.publishNoReplace(other,fh,'commit-r5.json'),{code:'EINVAL'});
  assert.equal(existsSync(join(owner,'commit-r5.json')),false);
  assert.equal(native.discardStagedFile(fh),true);native.close(fh);fh=undefined;
  assert.equal(existsSync(join(owner,'stage-r5.tmp')),false);
 }finally{if(other)native.close(other);if(fh)native.close(fh);if(oh)native.close(oh);if(rh)native.close(rh);rmSync(base,{recursive:true,force:true});}
});
