import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,realpathSync,lstatSync,renameSync,symlinkSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const require=createRequire(import.meta.url);
const native=require(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
function fixture(fn){
 const dir=mkdtempSync(join(temp,'ws-ai-init-'));const pins=[];
 const keep=h=>{pins.push(h);return h;};
 try{fn(dir,keep(native.openDirectory(dir)),keep);}
 finally{for(const h of pins.reverse())native.close(h);rmSync(dir,{recursive:true,force:true});}
}
test('I01 exclusive directory creation returns exact pinned identity and supports nested initialization',()=>fixture((dir,root,keep)=>{
 const owner=keep(native.createDirectory(root,'owner'));
 const ai=keep(native.createDirectory(owner,'ai'));
 const sessions=keep(native.createDirectory(ai,'sessions'));
 const session=keep(native.createDirectory(sessions,'session'));
 const s=lstatSync(join(dir,'owner','ai','sessions','session'),{bigint:true});
 const f=native.getInfo(session);
 assert.equal(f.isDirectory,true);assert.equal(f.isReparsePoint,false);
 assert.equal(f.volumeSerial,String(s.dev));assert.equal(f.fileIndex,String(s.ino));assert.equal(f.birthtimeNs,String(s.birthtimeNs));
 const stage=keep(native.createFile(session,'stage.tmp',Buffer.from('OURS')));
 assert.equal(native.publishNoReplace(session,stage,'commit.json'),true);native.close(stage);
 assert.deepEqual(native.readFile(session,'commit.json',100),Buffer.from('OURS'));
 assert.throws(()=>renameSync(join(dir,'owner'),join(dir,'moved')),e=>['EPERM','EBUSY','EACCES'].includes(e.code));
}));
test('I02 existing directory, file and junction are never adopted or changed',()=>fixture((dir,root)=>{
 mkdirSync(join(dir,'existing'));writeFileSync(join(dir,'existing','sentinel'),'FOREIGN');
 writeFileSync(join(dir,'file'),'FOREIGN');
 symlinkSync(join(dir,'existing'),join(dir,'alias'),'junction');
 for(const name of ['existing','file','alias'])assert.throws(()=>native.createDirectory(root,name),{code:'EEXIST'});
 assert.equal(readFileSync(join(dir,'existing','sentinel'),'utf8'),'FOREIGN');
 assert.equal(readFileSync(join(dir,'file'),'utf8'),'FOREIGN');
 assert.equal(lstatSync(join(dir,'alias')).isSymbolicLink(),true);
}));
test('I03 invalid names and closed parent are rejected without side effects',()=>fixture((dir,root)=>{
 for(const name of ['..','bad/name','bad.','bad ','bad:stream'])assert.throws(()=>native.createDirectory(root,name),{code:'EINVAL'});
 native.close(root);assert.throws(()=>native.createDirectory(root,'new'),{code:'ERR_HANDLE_CLOSED'});
 assert.deepEqual(readdirSync(dir),[]);
}));
