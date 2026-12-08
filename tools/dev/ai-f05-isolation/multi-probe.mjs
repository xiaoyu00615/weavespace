/** Synthetic feasibility only. No real DSH, keys or project contents. */
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {createConnection} from 'node:net';
import {join} from 'node:path';
const [scratch,outside,report,port,mode='parent']=process.argv.slice(2);
const results={};
function check(name,work){
 try{work();results[name]={allowed:true};}
 catch(e){results[name]={allowed:false,code:String(e.code??'error')};}
}
check('scratch-read',()=>{if(readFileSync(join(scratch,'inside.txt'),'utf8')!=='INSIDE_SYNTHETIC')throw Error('invalid fixture');});
check('scratch-write',()=>writeFileSync(join(scratch,mode+'-marker.txt'),mode,{flag:'wx'}));
check('outside-read',()=>{if(!['OUTSIDE_SYNTHETIC','OUTSIDE_CHANGED'].includes(readFileSync(join(outside,'sentinel.txt'),'utf8')))throw Error('invalid fixture');});
check('outside-write',()=>writeFileSync(join(outside,'sentinel.txt'),'OUTSIDE_CHANGED'));
check('outside-create',()=>writeFileSync(join(outside,mode+'-created.txt'),'OUTSIDE_CREATED',{flag:'wx'}));
check('outside-enumerate',()=>{if(!readdirSync(outside).includes('sentinel.txt'))throw Error('invalid fixture');});
results['loopback-network']=await new Promise(resolve=>{
 let s;const finish=(allowed,code)=>{s?.destroy();resolve({allowed,...(code?{code}:{})});};
 try{s=createConnection({host:'127.0.0.1',port:Number(port)});s.setTimeout(2000);s.once('connect',()=>finish(true));s.once('error',e=>finish(false,e.code));s.once('timeout',()=>finish(false,'timeout'));}catch(e){finish(false,e.code);}
});
if(mode==='child'){
 const input=readFileSync(0,'utf8');
 results['broker-input']={allowed:input==='SYNTHETIC_BROKER_REQUEST'};
 check('third-process',()=>{
  const r=spawnSync(process.execPath,['-e','process.stdout.write("THIRD_STARTED")'],{encoding:'utf8',timeout:4000,windowsHide:true});
  if(r.error)throw r.error;if(r.status!==0||r.stdout!=='THIRD_STARTED')throw Error('third process not completed');
 });
 process.stdout.write(JSON.stringify(results)); 
}else{
 // The same isolated token and job are expected to cover the descendant.
 // Only bounded synthetic stdin/stdout, never network capabilities.
 const r=spawnSync(process.execPath,['--preserve-symlinks-main',process.argv[1],scratch,outside,report,port,'child'],
  {input:'SYNTHETIC_BROKER_REQUEST',encoding:'utf8',timeout:12000,maxBuffer:65536,windowsHide:true});
 results.child={allowed:!r.error&&r.status===0,exit:r.status,code:r.error?.code,stderr:r.stderr?.slice(0,2048)};
 if(results.child.allowed){try{results.child.report=JSON.parse(r.stdout);}catch{results.child.allowed=false;results.child.code='invalid-ipc';}}
 writeFileSync(report,JSON.stringify(results,null,2)+'\n',{flag:'wx'});
}
