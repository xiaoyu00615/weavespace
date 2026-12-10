import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,readdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
const base=resolve(process.argv[2]);
const scratch=join(base,'worker-scratch');
await mkdir(scratch);
const report={scope:'actual DSH SDK child, independent Node24 diagnostic worker, local synthetic model, no OS confinement claim',checks:[],requests:[],node:process.version};
let child,server,exit=1;
function reply(text,n){
 return [{type:'message_start',message:{id:'probe-'+n,model:'deepseek-v4-pro',usage:{input_tokens:3,output_tokens:0}}},{type:'content_block_start',index:0,content_block:{type:'text',text}},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:1}},{type:'message_stop'}].map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('');
}
try{
 server=createServer((req,res)=>{
  let body='';req.setEncoding('utf8');req.on('data',c=>{body+=c;if(body.length>2000000)req.destroy();});
  req.on('end',()=>{
   try{
    const data=JSON.parse(body),tools=data.tools??[];
    report.requests.push({toolNames:Array.isArray(tools)?tools.map(t=>t.name):null,hasPrior:body.includes('WS_SYNTHETIC_FIRST_MARKER')&&body.includes('DSH_FIRST_ANSWER')});
    if(req.method!=='POST'||!Array.isArray(tools)||tools.length||report.requests.length>2){res.writeHead(400);res.end('rejected synthetic roster');return;}
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(reply(report.requests.length===1?'DSH_FIRST_ANSWER':'DSH_RESUMED_ANSWER',report.requests.length));
   }catch{res.writeHead(400);res.end('invalid synthetic request');}
  });
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const env=Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','TMPDIR','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
 child=fork(fileURLToPath(new URL('./diagnostic-worker.mjs',import.meta.url)),[scratch,'http://127.0.0.1:'+server.address().port],{env,cwd:base,stdio:['ignore','ignore','inherit','ipc']});
 const ended=once(child,'exit');const queue=[];let wake;
 child.on('message',v=>{queue.push(v);wake?.();});
 async function receive(predicate){
  const deadline=Date.now()+60000;
  while(Date.now()<deadline){
   const i=queue.findIndex(predicate);if(i>=0)return queue.splice(i,1)[0];
   if(child.exitCode!==null)throw Error('worker exited before reply');
   await new Promise(r=>{wake=r;setTimeout(r,100);});wake=undefined;
  }
  throw Error('worker IPC timeout');
 }
 const ready=await receive(m=>m.type==='ready');assert.equal(ready.sdkVersion,'0.2.3-alpha.4');assert.equal(ready.scope,'synthetic-only');report.checks.push('independent Node24 real SDK worker');
 const ask=async(kind,requestId,extra={})=>{child.send({version:1,kind,requestId,...extra});return receive(m=>m.type==='result'&&m.requestId===requestId);};
 assert.equal((await ask('run','bad',{text:'/quit'})).status,'rejected');
 assert.equal((await ask('run','bad-path',{text:'WS_SYNTHETIC_X',cwd:'C:/real-project'})).status,'rejected');
 assert.equal(report.requests.length,0);report.checks.push('slash and raw path inputs rejected before SDK call');
 const a=await ask('run','first',{text:'WS_SYNTHETIC_FIRST_MARKER'});
 assert.equal(a.status,'completed');assert.equal(a.text,'DSH_FIRST_ANSWER');
 assert.ok(queue.some(m=>m.type==='started'&&m.requestId==='first'&&m.runId===a.runId));
 assert.equal(report.requests.length,1);assert.deepEqual(report.requests[0].toolNames,[]);report.checks.push('normalized actual first turn, empty tool roster');
 assert.equal((await ask('run','first',{text:'WS_SYNTHETIC_DUPLICATE'})).status,'rejected');assert.equal(report.requests.length,1);report.checks.push('duplicate request rejected');
 assert.equal((await ask('reopen','resume')).status,'ready');assert.equal(report.requests.length,1);
 const b=await ask('run','second',{text:'WS_SYNTHETIC_FOLLOWUP'});assert.equal(b.status,'completed');assert.equal(b.text,'DSH_RESUMED_ANSWER');assert.equal(report.requests.length,2);assert.deepEqual(report.requests[1].toolNames,[]);assert.equal(report.requests[1].hasPrior,true);report.checks.push('SDK reopen resumes same native history without model replay');
 assert.deepEqual(await readdir(join(scratch,'synthetic-workspace')),[]);report.checks.push('scratch workspace unchanged');
 assert.equal((await ask('close','close')).status,'closed');
 const [code]=await ended;assert.equal(code,0);report.checks.push('worker and SDK close cleanly');
 exit=0;
}catch(e){report.failure=String(e);console.error(String(e));}
finally{
 if(child&&child.exitCode===null){child.disconnect?.();child.kill();}
 if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
 report.exit=exit;await writeFile(join(base,'dsh-worker-result.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(exit);
