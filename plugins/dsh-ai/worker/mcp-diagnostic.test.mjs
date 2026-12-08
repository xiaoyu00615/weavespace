/** Synthetic-only PRE-B; no project I/O, keys, production permission or OS isolation. */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {DeepSeekHarness} from '@deepseek-ai/dsh-sdk-client';
const base=resolve(process.argv[2]),repo=resolve(process.argv[3]);
const {createToolApprovalGateway}=await import(pathToFileURL(join(repo,'apps/server/src/ai-tool-approval.ts')).href);
const {createAgentProposalPort}=await import(pathToFileURL(join(repo,'apps/server/src/ai-tool-proposal-port.ts')).href);
const root=join(base,'mcp-scratch'),home=join(root,'dsh-home'),cwd=join(root,'workspace'),user=join(root,'user');
const report={scope:'actual pinned SDK, synthetic model + one proposal-only loopback MCP tool; no real write or OS isolation',checks:[],modelRequests:[],calls:[],errors:[]};
let server,harness,exit=1,active=true,commits=0,observes=0;
const scope={actorId:'synthetic',projectId:'synthetic',rootToken:'1:2:3',sessionId:'synthetic',runId:'synthetic',path:'notes.md',kind:'edit'};
const gateway=createToolApprovalGateway({allow:()=>active,observe:async()=>{observes++;return {kind:'file',identity:'wsid1:1:2',birthtimeNs:'123',parentToken:'parent',revision:'1',text:'OLD_SYNTHETIC'};},commit:async()=>{commits++;throw Error('No execution permitted');}});
const port=createAgentProposalPort(gateway,scope,()=>active);
const auth=randomUUID();
const valid={grantId:port.grantId,requestId:'first',after:'NEW_SYNTHETIC'};
const attempts=[valid,{...valid,grantId:randomUUID(),requestId:'wrong-grant'},valid,{...valid,requestId:'after-revoke'}];
const toolName='mcp__weavespace__propose_text';
const schema={type:'object',properties:{grantId:{type:'string'},requestId:{type:'string'},after:{type:'string'}},required:['grantId','requestId','after'],additionalProperties:false};
const tool={name:'propose_text',description:'Submit a synthetic text proposal for separate user approval; never performs writes.',inputSchema:schema};
function modelFrame(block,stop){
 return [{type:'message_start',message:{id:'probe-'+report.modelRequests.length,model:'deepseek-v4-pro',usage:{input_tokens:3,output_tokens:0}}},{type:'content_block_start',index:0,content_block:block},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:stop},usage:{output_tokens:1}},{type:'message_stop'}].map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('');
}
function json(res,status,value){res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));}
try{
 await mkdir(root);for(const p of [home,cwd,user])await mkdir(p);
 const sdk=JSON.parse(await readFile(new URL('./node_modules/@deepseek-ai/dsh-sdk-client/package.json',import.meta.url),'utf8'));
 const cli=JSON.parse(await readFile(new URL('./node_modules/@deepseek-ai/dsh/package.json',import.meta.url),'utf8'));
 assert.equal(process.version,'v24.22.3');assert.equal(sdk.version,'0.2.3-alpha.4');assert.equal(cli.version,sdk.version);
 server=createServer((req,res)=>{
  if(req.url==='/mcp'&&req.headers.authorization!=='Bearer '+auth){res.writeHead(403);res.end();return;}
  if(req.method==='GET'||req.method==='DELETE'){res.writeHead(405);res.end();return;}
  let body='';req.setEncoding('utf8');req.on('data',c=>{body+=c;if(body.length>2000000)req.destroy();});
  req.on('end',()=>void (async()=>{
   try{
    const m=JSON.parse(body);
    if(req.url==='/mcp'){
     if(req.method!=='POST'||m.jsonrpc!=='2.0'){json(res,400,{});return;}
     const result=value=>json(res,200,{jsonrpc:'2.0',id:m.id,result:value});
     if(m.method==='initialize'){result({protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'weavespace-synthetic',version:'1.0'}});return;}
     if(m.method==='notifications/initialized'||m.method==='notifications/cancelled'){res.writeHead(202);res.end();return;}
     if(m.method==='ping'){result({});return;}
     if(m.method==='tools/list'){result({tools:[tool]});return;}
     if(m.method==='tools/call'){
      if(m.params?.name!=='propose_text'){result({isError:true,content:[{type:'text',text:'denied'}]});return;}
      const p=await port.propose(m.params.arguments);
      report.calls.push({status:p.status});
      result({isError:p.status!=='proposed',content:[{type:'text',text:p.status==='proposed'?'proposal_pending_user_approval':'denied'}]});return;
     }
     json(res,200,{jsonrpc:'2.0',id:m.id??null,error:{code:-32601,message:'Method not found'}});return;
    }
    if(req.method!=='POST'){res.writeHead(405);res.end();return;}
    const names=(m.tools??[]).map(t=>t.name);
    report.modelRequests.push({names,priorToolResult:report.modelRequests.length===0?null:JSON.stringify(m.messages).includes('tool_result')});
    if(names.length!==1||names[0]!==toolName||report.modelRequests.length>5){json(res,400,{error:{message:'Unexpected roster or request count'}});return;}
    const i=report.modelRequests.length-1;
    if(i===3)active=false;
    const block=i<attempts.length?{type:'tool_use',id:'synthetic-tool-'+i,name:toolName,input:attempts[i]}:{type:'text',text:'SYNTHETIC_MCP_DONE'};
    res.writeHead(200,{'content-type':'text/event-stream'});res.end(modelFrame(block,i<attempts.length?'tool_use':'end_turn'));
   }catch(e){report.errors.push(String(e));if(!res.headersSent)res.writeHead(400);res.end();}
  })());
 });
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
 const endpoint='http://127.0.0.1:'+server.address().port;
 const authFailure=await fetch(endpoint+'/mcp',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal(authFailure.status,403);report.checks.push('unauthenticated MCP endpoint rejected');
 const patch=join(root,'mcp.patch.yml');
 await writeFile(patch,[
  '- id: mcp-resources','  disabled: true',
  '- insert:','    - id: ws-synthetic-mcp','      name: "@deepseek-ai/dsh-mcp-client"','      config:',
  '        transport: streamable-http','        serverName: weavespace','        url: '+JSON.stringify(endpoint+'/mcp'),
  '        headers:','          Authorization: '+JSON.stringify('Bearer '+auth),
  '        startupTimeoutMs: 30000','        toolCallTimeoutMs: 10000','        failOnStartupError: true',
  '        reconnect:','          enabled: false',''
 ].join('\n'));
 const env=Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','TMPDIR','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
 Object.assign(env,{HOME:user,USERPROFILE:user,APPDATA:join(user,'AppData','Roaming'),LOCALAPPDATA:join(user,'AppData','Local'),DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'weavespace-keyless-local-only',DEEPSEEK_BASE_URL:endpoint,NO_PROXY:'127.0.0.1,localhost'});
 harness=new DeepSeekHarness({profile:'sdk-minimal',patches:[fileURLToPath(new URL('./restricted-diagnostic.patch.yml',import.meta.url)),patch],dshHome:home,processCwd:cwd,cwd,env,provider:'deepseek-official',model:'deepseek-v4-pro',maxTokens:1024,initializeTimeoutMs:30000,requestTimeoutMs:30000,shutdownTimeoutMs:5000});
 const turn=await harness.run('WS_SYNTHETIC_MCP_TEST');
 assert.equal(turn.finalResponse,'SYNTHETIC_MCP_DONE');
 assert.equal(report.modelRequests.length,5);
 assert.deepEqual(report.calls.map(x=>x.status),['proposed','denied','denied','denied']);
 assert.equal(observes,1);assert.equal(commits,0);
 assert.ok(report.modelRequests.slice(1).every(x=>x.priorToolResult));
 report.checks.push('one exact model-facing tool, real positive proposal, wrong grant, replay and revoked run denied');
 await harness.close();harness=null;
 assert.deepEqual(await readdir(cwd),[]);report.checks.push('no file execution, synthetic workspace untouched');
 assert.deepEqual(report.errors,[]);exit=0;
}catch(e){report.failure=String(e);console.error(String(e));}
finally{
 port.close();gateway.revokeRun(scope.runId);
 if(harness)try{await harness.close();}catch{exit=1;}
 if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
 report.exit=exit;await writeFile(join(base,'dsh-mcp-result.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(exit);
