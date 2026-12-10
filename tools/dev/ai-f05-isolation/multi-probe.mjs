/** Synthetic two-process feasibility. No real DSH, keys or project contents. */
import {spawn} from 'node:child_process';
import {readFileSync,writeFileSync,appendFileSync,readdirSync} from 'node:fs';
import {createConnection} from 'node:net';
import {join} from 'node:path';
const [scratch,outside,report,port,mode='parent']=process.argv.slice(2);
const trace=stage=>appendFileSync(join(scratch,mode+'-trace.log'),stage+'\n');
const results={};
function check(name,work){
 try{work();results[name]={allowed:true};}
 catch(e){results[name]={allowed:false,code:String(e.code??'error')};}
 trace(name+':'+results[name].allowed);
}
// An elapsed deadline is NOT a denial; only a settled launch is evidence.
function runChild(args,input,deadline){
 return new Promise((resolve,reject)=>{
  let child,done=false,out='',err='',spawned=false;
  const settle=(value,error)=>{
   if(done)return;done=true;clearTimeout(timer);
   if(error)reject(error);else resolve(value);
  };
  const timer=setTimeout(()=>{
   trace('spawn-timeout');
   try{child?.kill();}catch{}
   settle(null,Error('child IPC deadline exceeded'));
  },deadline);
  try{
   child=spawn(process.execPath,args,{windowsHide:true,stdio:['pipe','pipe','pipe']});
   trace('spawn-called');
   child.once('spawn',()=>{spawned=true;trace('spawn-event');});
   child.once('error',e=>{trace('spawn-error:'+e.code);settle({allowed:false,spawned,code:e.code});});
   child.stdin.on('error',e=>trace('stdin-error:'+e.code));
   const append=(part,stream)=>{
    if(done)return;
    if(stream==='stdout')out+=part.toString('utf8');else err+=part.toString('utf8');
    if(Buffer.byteLength(out)+Buffer.byteLength(err)>65536){
     try{child.kill();}catch{}settle(null,Error('child IPC limit'));
    }
   };
   child.stdout.on('data',b=>append(b,'stdout'));
   child.stderr.on('data',b=>append(b,'stderr'));
   child.once('exit',(code,signal)=>trace('exit:'+code+':'+signal));
   child.once('close',(code,signal)=>{
    trace('close:'+code+':'+signal);
    settle({allowed:code===0,spawned,exit:code,signal,stdout:out,stderr:err.slice(0,2048)});
   });
   child.stdin.end(input);
  }catch(e){settle(null,e);}
 });
}
async function readRequest(){
 let text='';
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{process.stdin.pause();reject(Error('child input deadline'));},5000);
  function finish(error){
   clearTimeout(timer);process.stdin.pause();
   process.stdin.removeListener('data',data);process.stdin.removeListener('end',end);
   if(error)reject(error);else resolve(text);
  }
  function data(chunk){
   text+=chunk;
   if(text.length>128)finish(Error('child input too large'));
   else if(text.includes('\n'))finish();
  }
  function end(){finish(Error('child input ended without frame'));}
  process.stdin.setEncoding('utf8');process.stdin.on('data',data);process.stdin.once('end',end);process.stdin.resume();
 });
}
try{
 trace('entry');
 check('scratch-read',()=>{if(readFileSync(join(scratch,'inside.txt'),'utf8')!=='INSIDE_SYNTHETIC')throw Error('invalid fixture');});
 check('scratch-write',()=>writeFileSync(join(scratch,mode+'-marker.txt'),mode,{flag:'wx'}));
 check('outside-read',()=>{if(!['OUTSIDE_SYNTHETIC','OUTSIDE_CHANGED'].includes(readFileSync(join(outside,'sentinel.txt'),'utf8')))throw Error('invalid fixture');});
 check('outside-write',()=>writeFileSync(join(outside,'sentinel.txt'),'OUTSIDE_CHANGED'));
 check('outside-create',()=>writeFileSync(join(outside,mode+'-created.txt'),'OUTSIDE_CREATED',{flag:'wx'}));
 check('outside-enumerate',()=>{if(!readdirSync(outside).includes('sentinel.txt'))throw Error('invalid fixture');});
 results['loopback-network']=await new Promise(resolve=>{
  let socket;const finish=(allowed,code)=>{socket?.destroy();resolve({allowed,...(code?{code}:{})});};
  try{socket=createConnection({host:'127.0.0.1',port:Number(port)});socket.setTimeout(2000);socket.once('connect',()=>finish(true));socket.once('error',e=>finish(false,e.code));socket.once('timeout',()=>finish(false,'timeout'));}catch(e){finish(false,e.code);}
 });
 trace('network-settled');
 if(mode==='child'){
  trace('await-input');
  const input=await readRequest();
  results['broker-input']={allowed:input==='SYNTHETIC_BROKER_REQUEST\n'};
  trace('input-settled:'+results['broker-input'].allowed);
  const third=await runChild(['-e','require("node:fs").writeFileSync(process.argv[1],"THIRD_STARTED",{flag:"wx"});process.stdout.write("THIRD_STARTED")',join(scratch,'third-marker.txt')],'',5000);
  results['third-process']={...third,allowed:third.allowed&&third.stdout==='THIRD_STARTED'};
  trace('third-settled');
  writeFileSync(join(scratch,'child-report.json'),JSON.stringify(results),{flag:'wx'});
  process.stdout.write(JSON.stringify(results)+'\n');
 }else{
  const child=await runChild(['--preserve-symlinks-main',process.argv[1],scratch,outside,report,port,'child'],'SYNTHETIC_BROKER_REQUEST\n',16000);
  const {stdout,...rest}=child;results.child=rest;
  if(child.allowed){try{results.child.report=JSON.parse(stdout);}catch{results.child.allowed=false;results.child.code='invalid-ipc';}}
  trace('child-settled');
  writeFileSync(report,JSON.stringify(results,null,2)+'\n',{flag:'wx'});
 }
 trace('completed');
}catch(e){
 trace('failure:'+String(e));
 console.error(String(e));
 process.exitCode=1;
}
