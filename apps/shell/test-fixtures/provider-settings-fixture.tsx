import {createRoot} from 'react-dom/client';
import {ChatPanel} from '../../../plugins/ai-chat/panels/chat-panel.tsx';
import type {AiClientPort} from '../../../packages/contracts/ai-client.ts';
import {useState} from 'react';
import {ProviderSettingsPage} from '../../../plugins/ai-chat/panels/provider-settings-page.tsx';
import {createAiWorkState} from '../../../plugins/ai-chat/work-state.ts';
import type {AiProviderSettingsPort,AiProviderSettingsState} from '../../../packages/contracts/ai-provider-settings.ts';
// Test-only fixture. No real key, project, native approval, storage or network.
let stored:AiProviderSettingsState={catalog:{version:2,providers:[]},revision:null,configuredProviderIds:[],canSave:true};
let offline=true,fail=true,sequence=0,holdProbe=false,holdSave=false;
const pendingUntilAbort=(signal?:AbortSignal)=>new Promise<never>((_,reject)=>{if(signal?.aborted)reject(Error('fixture abort'));else signal?.addEventListener('abort',()=>reject(Error('fixture abort')),{once:true});});
const work=createAiWorkState();
const port:AiProviderSettingsPort={
 async probe(q,options){if(holdProbe){options?.onPhase?.('approval');await pendingUntilAbort(options?.signal);}if(offline)return {status:'unavailable'};if(q.credential.source!=='draft'||q.credential.secret!=='fixture-only-key')return {status:'auth'};return q.operation==='discover'?{status:'ready',operation:'discover',models:['wire-a','wire-c']}:{status:'ready',operation:'test'};},
 async read(){if(offline)throw Error('fixture unavailable');return stored;},
 async save(catalog,edits,revision,options){
  if(holdSave){options?.onPhase?.('approval');await pendingUntilAbort(options?.signal);}
  if(fail)return {status:'unavailable'};
  if(revision!==stored.revision)return {status:'conflict'};
  const ids=new Set(stored.configuredProviderIds);
  for(const e of edits){if(e.operation==='set')ids.add(e.providerId);else ids.delete(e.providerId);}
  stored={catalog,revision:'fixture-'+(++sequence),configuredProviderIds:[...ids],canSave:true};
  return {status:'ready',state:stored};
 }
};
const chatWork=createAiWorkState(()=>{},window.localStorage);
const projectId='fixture-project',projectDataId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222';
let removeModel=false;
const chatPort:AiClientPort={
 async projects(){return [{projectId,name:'Fixture project'}];},
 async list(){return {projectDataId,sessionIds:[sessionId],selectionScope:'a'.repeat(64)};},
 async create(){return {projectId,projectDataId,sessionId};},
 async read(){return [];},
 async models(){return [{id:'model-a',label:'Model A',model:'wire-a',providerId:'p1',providerName:'Provider One'},...(!removeModel?[{id:'model-b',label:'Model B',model:'wire-b',providerId:'p2',providerName:'Provider Two'}]:[])];},
 async credentialStatus(){return false;},
 async setCredential(){throw Error('not used');},
 async clearCredential(){throw Error('not used');},
 async testConnection(){throw Error('not used');},
 async send(){return {status:'unavailable'};}
};
function ChatFixture(){return <><button id="remove-model" onClick={()=>{removeModel=true;chatWork.notifyModelsChanged();}}>remove model</button><ChatPanel port={chatPort} work={chatWork}/></>;}
function Fixture(){const [mounted,setMounted]=useState(true);return <><button id="host-online" onClick={()=>{offline=false;}}>fixture online</button><button id="save-ok" onClick={()=>{fail=false;}}>fixture save succeeds</button><button id="hold-probe" onClick={()=>{holdProbe=!holdProbe;}}>hold probe</button><button id="hold-save" onClick={()=>{holdSave=!holdSave;}}>hold save</button><button id="toggle" onClick={()=>setMounted(v=>!v)}>toggle settings</button>{mounted&&<ProviderSettingsPage port={port} work={work}/>}</>;}
createRoot(document.getElementById('root')!).render(location.search==='?chat'?<ChatFixture/>:<Fixture/>);
