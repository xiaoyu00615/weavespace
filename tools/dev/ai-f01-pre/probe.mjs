// Actual published SDK + CLI process. Model only is a local deterministic substitute.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';

const dir=resolve(process.argv[2]??'');
assert.ok(process.argv[2], 'explicit owned probe directory required');
const home=join(dir,'dsh-home'),workspace=join(dir,'synthetic-workspace'),userHome=join(dir,'synthetic-user');
const patch=join(dir,'restricted-probe.patch.yml');
const out=join(dir,'probe-result.json');
const report={scope:'actual DSH SDK and child, synthetic localhost model, no tools called, no production data',node:process.version,platform:process.platform,requests:[],turns:[],checks:[],errors:[]};
let harness=null,server=null,exit=1;
function check(name,fn){fn();report.checks.push(name);}
function response(text,n){
 return [
  {type:'message_start',message:{id:'probe-'+n,model:'deepseek-v4-pro',usage:{input_tokens:3,output_tokens:0}}},
  {type:'content_block_start',index:0,content_block:{type:'text',text}},
  {type:'content_block_stop',index:0},
  {type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:1}},
  {type:'message_stop'},
 ].map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('');
}
try{
 for(const path of [home,workspace,userHome])await mkdir(path);
 const sdk=JSON.parse(await readFile(new URL('./node_modules/@deepseek-ai/dsh-sdk-client/package.json',import.meta.url),'utf8'));
 const cli=JSON.parse(await readFile(new URL('./node_modules/@deepseek-ai/dsh/package.json',import.meta.url),'utf8'));
 check('exact package versions',()=>{assert.equal(sdk.version,'0.2.3-alpha.4');assert.equal(cli.version,sdk.version);});
 report.versions={sdk:sdk.version,cli:cli.version};
 server=createServer((req,res)=>{
  let body='',tooBig=false;
  req.setEncoding('utf8');
  req.on('data',chunk=>{if(body.length+chunk.length>2_000_000){tooBig=true;req.destroy();}else body+=chunk;});
  req.on('end',()=>{
   try{
    assert.equal(tooBig,false);
    assert.equal(req.method,'POST');
    const data=JSON.parse(body);
    const tools=data.tools??[];
    report.requests.push({path:req.url,toolNames:Array.isArray(tools)?tools.map(t=>t.name):null,body:data});
    if(!Array.isArray(tools)||tools.length!==0){res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:'Probe refused: unexpected model-facing tool roster'}}));return;}
    if(report.requests.length>4){res.writeHead(400);res.end('bounded probe');return;}
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(response(report.requests.length===1?'WS_PROBE_FIRST_RESPONSE':'WS_PROBE_RESUMED_RESPONSE',report.requests.length));
   }catch(e){report.errors.push(String(e));res.writeHead(400);res.end('invalid synthetic request');}
  });
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
 const endpoint='http://127.0.0.1:'+server.address().port;
 // No inherited API keys, GitHub token, proxy vars, or real user home.
 const allowed=['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','TMPDIR','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'];
 const env=Object.fromEntries(allowed.filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
 Object.assign(env,{HOME:userHome,USERPROFILE:userHome,APPDATA:join(userHome,'AppData','Roaming'),LOCALAPPDATA:join(userHome,'AppData','Local'),DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'weavespace-keyless-local-only',DEEPSEEK_BASE_URL:endpoint,NO_PROXY:'127.0.0.1,localhost'});
 const options={profile:'sdk-minimal',patches:[patch],dshHome:home,processCwd:workspace,cwd:workspace,env,provider:'deepseek-official',model:'deepseek-v4-pro',maxTokens:1024,initializeTimeoutMs:30000,requestTimeoutMs:30000,shutdownTimeoutMs:5000};
 harness=new DeepSeekHarness(options);
 const first=await harness.run('WS_SYNTHETIC_HISTORY_MARKER_42');
 report.turns.push(first);
 check('first real SDK turn',()=>{assert.equal(first.finalResponse,'WS_PROBE_FIRST_RESPONSE');assert.ok(first.sessionId);assert.ok(first.events.some(e=>e.type==='turn/end'));assert.equal(report.requests.length,1);assert.deepEqual(report.requests[0].toolNames,[]);});
 const sessionId=first.sessionId;
 await harness.close();harness=null;
 report.checks.push('first SDK close returned');
 const paths=await readdir(join(home,'sessions'),{recursive:true});
 report.sessionFiles=paths;
 check('durable session files',()=>assert.ok(paths.some(p=>p.endsWith('.jsonl'))));
 harness=new DeepSeekHarness(options);
 const resumed=await harness.resumeSession(sessionId);
 check('resume did not invoke model',()=>assert.equal(report.requests.length,1));
 const second=await resumed.run('WS_SYNTHETIC_FOLLOWUP');
 report.turns.push(second);
 check('resumed exact session',()=>{assert.equal(second.sessionId,sessionId);assert.equal(second.finalResponse,'WS_PROBE_RESUMED_RESPONSE');assert.equal(report.requests.length,2);assert.deepEqual(report.requests[1].toolNames,[]);assert.match(JSON.stringify(report.requests[1].body),/WS_SYNTHETIC_HISTORY_MARKER_42/);assert.match(JSON.stringify(report.requests[1].body),/WS_PROBE_FIRST_RESPONSE/);});
 await harness.close();harness=null;
 report.checks.push('second SDK close returned');
 assert.deepEqual(await readdir(workspace),[]);
 report.checks.push('synthetic workspace remains empty');
 exit=0;
}catch(e){report.errors.push(e?.stack??String(e));console.error(String(e));}
finally{
 if(harness)try{await harness.close();}catch(e){report.errors.push('close: '+String(e));exit=1;}
 if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}
 report.exit=exit;
 await writeFile(out,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({exit,checks:report.checks,errors:report.errors,rosters:report.requests.map(x=>x.toolNames)}));
}
process.exit(exit);
