// Standalone rehearsal: source snapshots + disposable data only. No installer or real account.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const A='951c67041547051109283b2d8c8e197ec0cae1d3';
const B='22b35a9fd2d753bcd7c5c18f574b57a16834a654';
const repo=process.cwd();
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:45000}).trim();
git(repo,'merge-base','--is-ancestor',A,B);
const base=mkdtempSync(join(realpathSync.native(tmpdir()),'wsab-'));
const store=join(base,'store'),project=join(base,'project'),doc=join(project,'draft.md');
const slots={A:join(base,'a'),B:join(base,'b')},attached=[];
const input='已有的文档\n',changed='B 实际保存的新内容\n';
const control=join(project,'unchanged.txt');
const worker=String.raw`
import assert from 'node:assert/strict';
import {realpathSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const [phase,dir,root,initial,changed]=process.argv.slice(1);
const load=file=>import(pathToFileURL(join(process.cwd(),file)).href);
const {createFileProjectStore}=await load('apps/server/src/store/file-store.ts');
const {createDocumentService}=await load('packages/document/index.ts');
const {createLocalProvider}=await load('packages/storage/index.ts');
const {rootTokenOf}=await load('packages/storage/path-safety.ts');
const owner=createFileProjectStore({dir});
const id='historical-fixture';
try{
 if(phase==='seed')await owner.commitAdd({projectId:id,name:'Original label',rootDir:root,canonicalRoot:realpathSync.native(root),
  rootToken:rootTokenOf(root),grantSource:'os-dialog',opId:'historical-fixture-add'});
 assert.equal(owner.loadState().diskTrusted,true);
 const [row]=owner.load();
 assert.equal(owner.load().length,1);
 assert.equal(row.projectId,id);
 assert.equal(row.rootToken,rootTokenOf(root));
 assert.equal(row.name,phase==='read'?'Saved by B':'Original label');
 const docs=createDocumentService(),provider=createLocalProvider({rootDir:root});
 const session=await docs.openSession({resourceId:'fixture-doc',path:'draft.md',provider});
 assert.equal(docs.getBuffer(session.sessionId),phase==='read'?changed:initial);
 if(phase==='write'){
  docs.applyEdit(session.sessionId,changed);
  const saved=await docs.save(session.sessionId,bytes=>bytes);
  assert.equal(saved.status,'COMMITTED');
  await owner.commitRename({projectId:id,name:'Saved by B'});
 }
 console.log(JSON.stringify({phase,commitSeq:owner.loadState().commitSeq}));
}finally{owner.close();}
`;
const fingerprint=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const data=()=>[fingerprint(doc),fingerprint(join(store,'workspace.json')),fingerprint(control)];
function phase(slot,action,seq){
 const stdout=execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',worker,
  action,store,project,input,changed],{cwd:slots[slot],encoding:'utf8',timeout:15000,windowsHide:true});
 assert.deepEqual(JSON.parse(stdout),{phase:action,commitSeq:seq});
 assert.equal(existsSync(join(store,'workspace.lock')),false,'normal close must release own lock');
 console.log(slot+' '+action+' PASS (Store commitSeq '+seq+')');
}
try{
 for(const [key,sha] of Object.entries({A,B})){
  git(repo,'worktree','add','--detach',slots[key],sha);attached.push(slots[key]);
  assert.equal(git(slots[key],'rev-parse','HEAD'),sha);
  console.log(key+' = '+sha);
 }
 mkdirSync(store);mkdirSync(project);writeFileSync(doc,input);writeFileSync(control,'unrelated fixture bytes');
 phase('A','seed',1);
 const before=data();
 phase('B','write',2);
 const latest=data();
 assert.notEqual(latest[0],before[0]);
 assert.notEqual(latest[1],before[1]);
 assert.equal(latest[2],before[2]);
 assert.equal(readFileSync(doc,'utf8'),changed);
 phase('A','read',2);
 assert.deepEqual(data(),latest,'opening A must preserve everything that B saved');
 phase('B','read',2);
 assert.deepEqual(data(),latest,'reopening B must preserve the same committed bytes');
 console.log('PASS: A→B→A→B; B-saved document and Store survive; unrelated file unchanged');
}finally{
 for(const slot of attached.reverse())git(repo,'worktree','remove',slot);
 rmSync(base,{recursive:true,force:true});
}
