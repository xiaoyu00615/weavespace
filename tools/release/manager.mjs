/**
 * Local release control plane. Deliberately outside Host, Shell and plugins.
 * The CLI has a fixed upstream; a local upstream/build may be injected only by tests.
 */
import {execFileSync,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,realpathSync,mkdirSync,readdirSync,readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {dirname,join,resolve,relative,isAbsolute} from 'node:path';

export const UPSTREAM='https://github.com/xiaoyu00615/weavespace.git';
export const CHANNELS=Object.freeze({stable:'refs/heads/release/stable',preview:'refs/heads/wip/v01-ai-chat-release-r1'});
const SHA=/^[0-9a-f]{40}$/;
const SLOT=/^[0-9a-f]{16}$/;
// Keep MSBuild intermediates below the legacy Windows path limit.
const MAX_WINDOWS_STAGE_PATH=100;
export function assertStagePath(cwd,platform=process.platform){
 if(platform==='win32'&&resolve(cwd).length>MAX_WINDOWS_STAGE_PATH)throw Error('Installation path too long for native build; choose a short root such as D:\\WS-App');
}
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function directory(path){
 const p=resolve(path),s=lstatSync(p);
 if(!s.isDirectory()||s.isSymbolicLink()||!same(p,realpathSync.native(p)))throw Error('Expected ordinary canonical directory');
 return p;
}
export function outsideInstall(install,path){
 const a=directory(install),b=directory(path);
 const inside=(x,y)=>{const r=relative(x,y);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+(process.platform==='win32'?'\\':'/')));};
 if(inside(a,b)||inside(b,a))throw Error('Workspace data must be separate from the installation');
 return b;
}
function readRegular(path){
 const s=lstatSync(path);
 if(!s.isFile()||s.isSymbolicLink()||!same(resolve(path),realpathSync.native(path))||s.size>65536)throw Error('Invalid control file');
 return readFileSync(path,'utf8');
}
function exact(value,keys){return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
function validEntry(e){return e===null||exact(e,['sha','slot'])&&typeof e.sha==='string'&&SHA.test(e.sha)&&typeof e.slot==='string'&&SLOT.test(e.slot);}
function validateState(s){
 if(!exact(s,['version','channel','active','previous'])||s.version!==1||!Object.hasOwn(CHANNELS,s.channel)||!validEntry(s.active)||!validEntry(s.previous)||(!s.active&&s.previous)||s.active&&s.previous&&s.active.slot===s.previous.slot)throw Error('Invalid release state');
 return s;
}
function git(args,cwd){
 const env={...process.env};
 // Do not inherit a caller's working-tree/index override.
 for(const k of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_CONFIG_COUNT','GIT_CONFIG_PARAMETERS'])delete env[k];
 return execFileSync('git',args,{cwd,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:180000,maxBuffer:8*1024*1024,windowsHide:true}).trim();
}
export function npmCli(){
 const p=join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
 if(!existsSync(p))throw Error('Use the standard Windows Node.js distribution (npm CLI missing)');
 return p;
}
export function buildRelease(cwd){
 if(process.platform!=='win32')throw Error('V0.1 release build requires Windows');
 if(process.versions.node!=='22.23.5')throw Error('Use the CI-verified Node.js v22.23.5');
 const npm=npmCli();
 const commands=[
  [npm,'ci','--ignore-scripts'],[npm,'ci','--prefix','apps/shell'],
  [npm,'run','typecheck'],[npm,'run','typecheck:apps'],[npm,'run','build:shell'],
  ['tools/build-ai-session-native.mjs'],['tools/build-ai-credential-native.mjs'],
 ];
 const env={...process.env};delete env.WS_AI_HOST_CONFIG;delete env.NODE_OPTIONS;
 for(const args of commands){
  const r=spawnSync(process.execPath,args,{cwd,env,stdio:'inherit',windowsHide:true});
  if(r.error||r.status!==0)throw Error('Release preparation failed: '+args.slice(-2).join(' '));
 }
 verifyRelease(cwd);
}

export function verifyRelease(cwd){
 for(const file of ['apps/shell/dist/index.html','apps/shell/node_modules/vite/bin/vite.js','packages/storage/native/windows/build/Release/ai_session_native.node','packages/ai/native/windows/build/Release/ai_credential_vault.node']){
  const path=join(cwd,file);let s;
  try{s=lstatSync(path);}catch{throw Error('Missing release output: '+file);}
  if(!s.isFile()||s.isSymbolicLink()||s.size===0||!same(resolve(path),realpathSync.native(path)))throw Error('Invalid release output: '+file);
 }
}

export function createReleaseManager({root,remote=UPSTREAM,build=buildRelease,verify=build===buildRelease?verifyRelease:()=>{}}){
 const install=resolve(root),statePath=join(install,'state.json'),mirror=join(install,'repo.git'),versions=join(install,'versions'),lock=join(install,'operation.lock');
 function bare(args){return git(['--git-dir='+mirror,...args],install);}
 function load(){
  directory(install);directory(mirror);directory(versions);
  const s=validateState(JSON.parse(readRegular(statePath)));
  if(bare(['config','--get','remote.origin.url'])!==remote)throw Error('Unexpected upstream');
  return s;
 }
 function acquire(){
  directory(install);
  writeFileSync(lock,JSON.stringify({pid:process.pid})+'\n',{flag:'wx',mode:0o600});
  return ()=>unlinkSync(lock);
 }
 function save(s){
  validateState(s);
  const tmp=join(install,'state-'+randomUUID()+'.tmp');
  writeFileSync(tmp,JSON.stringify(s,null,2)+'\n',{flag:'wx',mode:0o600});
  // Never delete the existing pointer first; rename failure leaves it intact.
  renameSync(tmp,statePath);
 }
 function remoteHead(s){
  const ref=CHANNELS[s.channel],raw=git(['ls-remote','--exit-code','--refs',remote,ref],install);
  const [sha,name,...extra]=raw.split(/\s+/);
  if(!SHA.test(sha)||name!==ref||extra.length)throw Error('Channel has no unambiguous published head');
  return sha;
 }
 function versionPath(e){
  if(!e||!validEntry(e))throw Error('No prepared version');
  const cwd=directory(join(versions,e.slot));
  if(git(['rev-parse','HEAD'],cwd)!==e.sha||!same(resolve(git(['rev-parse','--show-toplevel'],cwd)),cwd))throw Error('Version identity mismatch');
  if(git(['status','--porcelain','--untracked-files=all'],cwd)!=='')throw Error('Prepared tracked source has changed');
  return cwd;
 }
 function init(channel){
  if(!Object.hasOwn(CHANNELS,channel))throw Error('Select stable or preview');
  assertStagePath(join(versions,'0000000000000000'));
  if(!existsSync(install))mkdirSync(install,{recursive:true});
  directory(install);
  if(readdirSync(install).length!==0)throw Error('Installation directory must be empty');
  const unlock=acquire();
  try{
   mkdirSync(versions);
   git(['init','--bare',mirror],install);
   bare(['remote','add','origin',remote]);
   save({version:1,channel,active:null,previous:null});
  }finally{unlock();}
 }
 function status(){const s=load();return {channel:s.channel,current:s.active?.sha??null,previous:s.previous?.sha??null};}
 function check(){const s=load(),latest=remoteHead(s);return {...status(),latest,updateAvailable:s.active?.sha!==latest};}
 function update(approvedSha){
  if(typeof approvedSha!=='string'||!SHA.test(approvedSha))throw Error('Explicit full approved commit SHA required');
  const unlock=acquire();
  try{
   const s=load();
   if(remoteHead(s)!==approvedSha)throw Error('Channel head changed; check again before approving');
   if(s.active){const active=versionPath(s.active);if(s.active.sha===approvedSha){verify(active);return {status:'unchanged',sha:approvedSha};}}
   bare(['fetch','--no-tags','--no-recurse-submodules','origin',CHANNELS[s.channel]]);
   if(bare(['rev-parse','FETCH_HEAD'])!==approvedSha)throw Error('Channel head changed during fetch');
   if(s.active){
    try{bare(['merge-base','--is-ancestor',s.active.sha,approvedSha]);}
    catch{throw Error('Non-fast-forward update refused; use a separately reviewed release');}
   }
   const entry={sha:approvedSha,slot:randomUUID().replaceAll('-','').slice(0,16)};
   const cwd=join(versions,entry.slot);
   assertStagePath(cwd);
   if(existsSync(cwd))throw Error('Version slot already exists; retry without overwriting it');
   bare(['worktree','add','--detach',cwd,approvedSha]);
   versionPath(entry);
   build(cwd);
   verify(versionPath(entry));
   // Commit only after build and identity verification. The previous slot is not modified.
   save({...s,active:entry,previous:s.active});
   return {status:'updated',sha:approvedSha,previous:s.active?.sha??null};
  }finally{unlock();}
 }
 function rollback(){
  const unlock=acquire();
  try{
   const s=load();
   if(!s.previous)throw Error('No previous prepared version');
   verify(versionPath(s.previous));
   save({...s,active:s.previous,previous:s.active});
   return {status:'rolled-back',sha:s.previous.sha};
  }finally{unlock();}
 }
 function beginLaunch(){
  const unlock=acquire();
  try{const s=load(),cwd=versionPath(s.active);verify(cwd);return {cwd,sha:s.active.sha,unlock};}
  catch(e){unlock();throw e;}
 }
 return Object.freeze({init,status,check,update,rollback,beginLaunch});
}
