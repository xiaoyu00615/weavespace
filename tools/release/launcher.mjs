/** Foreground launcher; never edits project or credential files itself. */
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {outsideInstall,ensureStoreKind} from './manager.mjs';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
function portFree(port){
 return new Promise((res,rej)=>{
  const s=createServer();s.once('error',()=>rej(Error('Port '+port+' is already in use')));
  s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(err=>err?rej(err):res()));
 });
}
function start(args,cwd,env,ipc=false){
 const p=spawn(process.execPath,args,{cwd,env,stdio:['ignore','inherit','inherit',...(ipc?['ipc']:[])],windowsHide:false});
 const state={p,closed:false,error:null,code:null,ready:false};
 state.done=new Promise(res=>{
  p.once('error',e=>{state.error=e;});
  p.once('close',(code)=>{state.code=code;state.closed=true;res(code);});
 });
 if(ipc)p.on('message',m=>{if(m==='ws-release:ready')state.ready=true;});
 return state;
}
async function bootstrapFrom(release){
 return import(pathToFileURL(join(release.cwd,'tools/dev/v01-ai-bootstrap.mjs')).href);
}
export async function initializeReleaseAi({manager,root,store}){
 if(process.platform!=='win32')throw Error('V0.1 launcher requires Windows');
 const data=ensureStoreKind(outsideInstall(root,store),'release');
 const release=manager.beginLaunch();
 try{
  const bootstrap=await bootstrapFrom(release);
  await bootstrap.initializeDevAi(release.cwd,data,{kind:'release'});
 }finally{release.unlock();}
}
export async function launch({manager,root,store,aiConfig,ai=false,openBrowser=false}){
 if(process.platform!=='win32')throw Error('V0.1 launcher requires Windows');
 if(ai&&aiConfig)throw Error('Explicit AI bootstrap and manual AI config are mutually exclusive');
 const data=ensureStoreKind(outsideInstall(root,store),'release');
 const env={...process.env};for(const k of Object.keys(env))if(['WS_AI_HOST_CONFIG','NODE_OPTIONS','WS_PORT','WS_API_TARGET'].includes(k.toUpperCase()))delete env[k];
 if(aiConfig){
  const f=resolve(aiConfig),s=lstatSync(f);
  if(!s.isFile()||s.isSymbolicLink()||s.size>65536||realpathSync.native(f).toLowerCase()!==f.toLowerCase())throw Error('Invalid local AI config');
  outsideInstall(root,join(f,'..'));
  env.WS_AI_HOST_CONFIG=readFileSync(f,'utf8');
 }
 const release=manager.beginLaunch();let shell,host,requested=false,delivered=false,reader;
 function stop(){
  requested=true;
  if(host&&!host.closed&&!delivered&&host.p.connected){
   delivered=true;
   host.p.send('ws-release:shutdown',err=>{
    if(err)console.error('Host shutdown not confirmed; update lock remains until Host exits.');
   });
  }
 }
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
 try{
  if(ai){const bootstrap=await bootstrapFrom(release);env.WS_AI_HOST_CONFIG=bootstrap.createBootstrapStore(data,bootstrap.loadBootstrapVault(release.cwd),{kind:'release'}).load();}
  await portFree(5177);await portFree(5178);
  reader=createInterface({input:process.stdin,terminal:false});
  reader.on('line',line=>{if(line.trim().toLowerCase()==='q')stop();});
  if(requested)return;
  const shellEnv={...env,WS_API_TARGET:'http://127.0.0.1:5177'};delete shellEnv.WS_AI_HOST_CONFIG;
  shell=start([join(release.cwd,'apps/shell/node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port','5178','--strictPort'],join(release.cwd,'apps/shell'),shellEnv);
  host=start(['--experimental-strip-types',fileURLToPath(new URL('./host-entry.mjs',import.meta.url)),join(release.cwd,'apps/server/src/main.ts'),'--workspace-store',data,'5177'],release.cwd,env,true);
  if(requested)stop();
  const deadline=Date.now()+25000;let ready=false;
  while(!requested&&Date.now()<deadline&&!shell.closed&&!host.closed){
   if(host.ready){
    try{
     const [ui,health]=await Promise.all([fetch('http://127.0.0.1:5178/',{signal:AbortSignal.timeout(1000)}),fetch('http://127.0.0.1:5178/api/health',{signal:AbortSignal.timeout(1000)})]);
     const h=await health.json();
     if(ui.ok&&health.ok&&h.status==='APPLIED'&&h.mode==='live'&&h.workspaceMode==='multi'){ready=true;break;}
    }catch{}
   }
   await delay(150);
  }
  if(ready&&!requested){
   console.log('WeaveSpace '+release.sha+' READY: http://127.0.0.1:5178/');
   console.log('Save open documents in the workbench, then enter q and press Enter to close before updating.');
   if(ai||aiConfig){
    try{
     const r=await fetch('http://127.0.0.1:5178/api/extensions/ai/availability',{signal:AbortSignal.timeout(2000)});
     if(!r.ok||(await r.json()).available!==true)console.error('AI configuration not confirmed; core workspace is available.');
    }catch{console.error('AI configuration not confirmed; core workspace is available.');}
   }
   if(openBrowser&&!requested){
    const browser=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Start-Process 'http://127.0.0.1:5178/'"],{env:shellEnv,stdio:'ignore',windowsHide:true});
    browser.on('error',()=>console.error('Open http://127.0.0.1:5178/ in your browser.'));
    browser.unref();
   }
   const ended=await Promise.race([host.done.then(()=> 'host'),shell.done.then(()=> 'shell')]);
   if(ended==='shell'&&!host.closed&&!requested){console.error('Shell stopped unexpectedly; closing Host normally.');process.exitCode=1;stop();}
  }else{
   if(!requested){console.error('Startup not confirmed; closing Host normally.');process.exitCode=1;}
   stop();
  }
  if(!host.closed)await host.done;
  if(host.code!==0||(!ready&&!requested))process.exitCode=1;
 }finally{
  // A failed graceful shutdown must not become a forced kill or an unlocked update.
  if(host&&!host.closed){stop();await host.done;}
  if(shell&&!shell.closed){shell.p.kill();await shell.done;}
  reader?.close();process.stdin.pause();
  process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);release.unlock();
 }
}
