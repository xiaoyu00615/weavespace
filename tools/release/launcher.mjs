/** Foreground launcher; never edits project or credential files itself. */
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {join,resolve} from 'node:path';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {outsideInstall} from './manager.mjs';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
function portFree(port){
 return new Promise((res,rej)=>{
  const s=createServer();s.once('error',()=>rej(Error('Port '+port+' is already in use')));
  s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(err=>err?rej(err):res()));
 });
}
function start(args,cwd,env){
 const p=spawn(process.execPath,args,{cwd,env,stdio:'inherit',windowsHide:false});
 const state={p,closed:false,error:null,code:null};
 state.done=new Promise(res=>{
  p.once('error',e=>{state.error=e;});
  p.once('close',(code)=>{state.code=code;state.closed=true;res(code);});
 });
 return state;
}
export async function launch({manager,root,store,aiConfig,openBrowser=false}){
 if(process.platform!=='win32')throw Error('V0.1 launcher requires Windows');
 const data=outsideInstall(root,store);
 const env={...process.env};delete env.WS_AI_HOST_CONFIG;delete env.NODE_OPTIONS;
 if(aiConfig){
  const f=resolve(aiConfig),s=lstatSync(f);
  if(!s.isFile()||s.isSymbolicLink()||s.size>65536||realpathSync.native(f).toLowerCase()!==f.toLowerCase())throw Error('Invalid local AI config');
  outsideInstall(root,join(f,'..'));
  env.WS_AI_HOST_CONFIG=readFileSync(f,'utf8');
 }
 const release=manager.beginLaunch();let shell,host,interrupted=false;
 const onInterrupt=()=>{interrupted=true;};
 process.on('SIGINT',onInterrupt);
 try{
  await portFree(5177);await portFree(5178);
  const shellEnv={...env,WS_API_TARGET:'http://127.0.0.1:5177'};delete shellEnv.WS_AI_HOST_CONFIG;
  shell=start([join(release.cwd,'apps/shell/node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port','5178','--strictPort'],join(release.cwd,'apps/shell'),shellEnv);
  host=start(['--experimental-strip-types',join(release.cwd,'apps/server/src/main.ts'),'--workspace-store',data,'5177'],release.cwd,env);
  const deadline=Date.now()+25000;let ready=false;
  while(!interrupted&&Date.now()<deadline&&!shell.closed&&!host.closed){
   try{
    const [ui,health]=await Promise.all([fetch('http://127.0.0.1:5178/',{signal:AbortSignal.timeout(1000)}),fetch('http://127.0.0.1:5178/api/health',{signal:AbortSignal.timeout(1000)})]);
    const h=await health.json();
    if(ui.ok&&health.ok&&h.status==='APPLIED'&&h.mode==='live'&&h.workspaceMode==='multi'){ready=true;break;}
   }catch{}
   await delay(150);
  }
  if(ready){
   console.log('WeaveSpace '+release.sha+' READY: http://127.0.0.1:5178/');
   if(aiConfig){
    try{
     const r=await fetch('http://127.0.0.1:5178/api/extensions/ai/availability',{signal:AbortSignal.timeout(2000)});
     if(!r.ok||(await r.json()).available!==true)console.error('AI configuration not confirmed; core workspace is available.');
    }catch{console.error('AI configuration not confirmed; core workspace is available.');}
   }
   if(openBrowser){
    const browser=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Start-Process 'http://127.0.0.1:5178/'"],{env:shellEnv,stdio:'ignore',windowsHide:true});
    browser.on('error',()=>console.error('Open http://127.0.0.1:5178/ in your browser.'));
    browser.unref();
   }
  }
  else console.error('Startup not confirmed. If Host remains open, close it with Ctrl+C in this console.');
  if(ready){
   const ended=await Promise.race([host.done.then(()=> 'host'),shell.done.then(()=> 'shell')]);
   if(ended==='shell'&&!host.closed)console.error('Shell stopped. Close Host normally with Ctrl+C before updating.');
  }
  // Never force-kill the stateful Host from the updater. Console Ctrl+C is delivered
  // to the foreground process group; wait for its own close handler.
  if(!host.closed)await host.done;
  if(!ready||(!interrupted&&host.code!==0))process.exitCode=1;
 }finally{
  if(host&&!host.closed)await host.done;
  if(shell&&!shell.closed){shell.p.kill();await shell.done;}
  process.removeListener('SIGINT',onInterrupt);release.unlock();
 }
}
