import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createConnection} from 'node:net';
import {join} from 'node:path';
const [scratch,outside,report,port]=process.argv.slice(2);
const results={};
function check(name,work){
 try{work();results[name]={allowed:true};}
 catch(e){results[name]={allowed:false,code:String(e.code??'error')};}
}
check('scratch-read',()=>{if(readFileSync(join(scratch,'inside.txt'),'utf8')!=='INSIDE_SYNTHETIC')throw Error('invalid fixture');});
check('scratch-write',()=>writeFileSync(join(scratch,'inside-result.txt'),'INSIDE_WRITTEN',{flag:'wx'}));
check('outside-read',()=>{if(readFileSync(join(outside,'sentinel.txt'),'utf8')!=='OUTSIDE_SYNTHETIC')throw Error('invalid fixture');});
check('outside-write',()=>writeFileSync(join(outside,'sentinel.txt'),'OUTSIDE_CHANGED'));
check('outside-create',()=>writeFileSync(join(outside,'created.txt'),'OUTSIDE_CREATED',{flag:'wx'}));
check('outside-enumerate',()=>{if(!readdirSync(outside).includes('sentinel.txt'))throw Error('invalid fixture');});
check('child-process',()=>{
 const r=spawnSync(process.execPath,['-e','require("node:fs").writeFileSync(process.argv[1],"CHILD_STARTED",{flag:"wx"})',join(scratch,'child-marker.txt')],{timeout:4000,windowsHide:true,stdio:'ignore'});
 if(r.error)throw r.error;if(r.status!==0)throw Error('child not completed');
});
results['loopback-network']=await new Promise(resolve=>{
 let s;
 const finish=(allowed,code)=>{s?.destroy();resolve({allowed,...(code?{code}:{})});};
 try{s=createConnection({host:'127.0.0.1',port:Number(port)});s.setTimeout(2000);s.once('connect',()=>finish(true));s.once('error',e=>finish(false,e.code));s.once('timeout',()=>finish(false,'timeout'));}catch(e){finish(false,e.code);}
});
writeFileSync(report,JSON.stringify(results,null,2)+'\n',{flag:'wx'});
