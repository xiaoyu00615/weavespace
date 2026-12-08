/**
 * PRE-B worker candidate, NOT a production sandbox or a shipping agent.
 * Only disposable synthetic data and localhost mock model are admitted.
 * Host Node22 must not import this module. Never pass real project paths or keys.
 */
import {DeepSeekHarness} from '@deepseek-ai/dsh-sdk-client';
import {mkdir,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const base=process.argv[2];
const url=process.argv[3];
if(process.version!=='v24.22.3'||!process.send||!base||!url)throw Error('diagnostic worker environment unavailable');
const endpoint=new URL(url);
if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash)throw Error('synthetic loopback endpoint required');
const dir=resolve(base),home=join(dir,'dsh-home'),workspace=join(dir,'synthetic-workspace'),userHome=join(dir,'synthetic-user');
const patch=fileURLToPath(new URL('./restricted-diagnostic.patch.yml',import.meta.url));
const env=Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','TEMP','TMP','TMPDIR','OS','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
Object.assign(env,{HOME:userHome,USERPROFILE:userHome,APPDATA:join(userHome,'AppData','Roaming'),LOCALAPPDATA:join(userHome,'AppData','Local'),DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',DEEPSEEK_API_KEY:'weavespace-keyless-local-only',DEEPSEEK_BASE_URL:endpoint.origin,NO_PROXY:'127.0.0.1,localhost'});
const options={profile:'sdk-minimal',patches:[patch],dshHome:home,processCwd:workspace,cwd:workspace,env,provider:'deepseek-official',model:'deepseek-v4-pro',maxTokens:1024,initializeTimeoutMs:30000,requestTimeoutMs:30000,shutdownTimeoutMs:5000};
const send=(v)=>{if(process.connected)process.send(v);};
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(v);
let harness=null,boundSession=null,session=null,busy=false,closing=false,poisoned=false;
const used=new Set();
async function shutdown(){
 if(closing)return;closing=true;
 try{await harness?.close();}finally{harness=null;boundSession=null;if(process.connected)process.disconnect();}
}
process.on('disconnect',()=>{void shutdown().then(()=>process.exit(0),()=>process.exit(1));});
try{
 for(const p of [home,workspace,userHome])await mkdir(p);
 const sdk=JSON.parse(await readFile(new URL('./node_modules/@deepseek-ai/dsh-sdk-client/package.json',import.meta.url),'utf8'));
 const cli=JSON.parse(await readFile(new URL('./node_modules/@deepseek-ai/dsh/package.json',import.meta.url),'utf8'));
 if(sdk.version!=='0.2.3-alpha.4'||cli.version!==sdk.version)throw Error('SDK version mismatch');
 send({version:1,type:'ready',engine:'dsh',sdkVersion:sdk.version,node:process.version,scope:'synthetic-only'});
 process.on('message',async m=>{
  if(!m||!id(m.requestId))return;
  const requestId=m.requestId;
  const result=(status,code)=>send({version:1,type:'result',requestId,status,...(code?{code}:{})});
  if(m.version!==1||!['run','reopen','close'].includes(m.kind)){result('rejected','protocol');return;}
  if(busy||closing){result('rejected','busy');return;}
  if(used.has(requestId)||used.size>=32){result('rejected','duplicate-or-limit');return;}
  if(m.kind==='run'&&(!exact(m,['version','kind','requestId','text'])||typeof m.text!=='string'||!/^WS_SYNTHETIC_[A-Z0-9_]{1,96}$/.test(m.text))){result('rejected','synthetic-only');return;}
  if(m.kind!=='run'&&!exact(m,['version','kind','requestId'])){result('rejected','protocol');return;}
  used.add(requestId);busy=true;
  try{
   if(m.kind==='close'){await harness?.close();harness=null;boundSession=null;result('closed');closing=true;process.disconnect();return;}
   if(poisoned){result('rejected','worker-unavailable');return;}
   if(m.kind==='reopen'){
    if(!session){result('rejected','no-session');return;}
    await harness?.close();boundSession=null;harness=new DeepSeekHarness(options);
    boundSession=await harness.resumeSession(session);result('ready');return;
   }
   if(!harness)harness=new DeepSeekHarness(options);
   const runId=randomUUID();send({version:1,type:'started',requestId,runId});
   const turn=await (boundSession??harness).run(m.text);
   if(typeof turn.sessionId!=='string'||!turn.sessionId||session&&session!==turn.sessionId||
      typeof turn.finalResponse!=='string'||!turn.finalResponse||Buffer.byteLength(turn.finalResponse)>65536||
      !turn.events.some(e=>e.type==='turn/end'))throw Error('unconfirmed SDK turn');
   session=turn.sessionId;
   // No SDK raw events, tool payloads, paths, credentials or native session IDs in the IPC reply.
   send({version:1,type:'result',requestId,status:'completed',runId,text:turn.finalResponse});
  }catch{poisoned=true;result('failed','engine');}
  finally{busy=false;}
 });
}catch{send({version:1,type:'unavailable'});process.exitCode=1;process.disconnect();}
