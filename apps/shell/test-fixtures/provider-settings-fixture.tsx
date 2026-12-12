import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {ProviderSettingsPage} from '../../../plugins/ai-chat/panels/provider-settings-page.tsx';
import {createAiWorkState} from '../../../plugins/ai-chat/work-state.ts';
import type {AiProviderSettingsPort,AiProviderSettingsState} from '../../../packages/contracts/ai-provider-settings.ts';
// Test-only fixture. No real key, project, native approval, storage or network.
let stored:AiProviderSettingsState={catalog:{version:2,providers:[]},revision:null,configuredProviderIds:[],canSave:true};
let offline=true,fail=true,sequence=0;
const work=createAiWorkState();
const port:AiProviderSettingsPort={
 async probe(q){if(offline)return {status:'unavailable'};if(q.credential.source!=='draft'||q.credential.secret!=='fixture-only-key')return {status:'auth'};return q.operation==='discover'?{status:'ready',operation:'discover',models:['wire-a','wire-c']}:{status:'ready',operation:'test'};},
 async read(){if(offline)throw Error('fixture unavailable');return stored;},
 async save(catalog,edits,revision){
  if(fail)return {status:'unavailable'};
  if(revision!==stored.revision)return {status:'conflict'};
  const ids=new Set(stored.configuredProviderIds);
  for(const e of edits){if(e.operation==='set')ids.add(e.providerId);else ids.delete(e.providerId);}
  stored={catalog,revision:'fixture-'+(++sequence),configuredProviderIds:[...ids],canSave:true};
  return {status:'ready',state:stored};
 }
};
function Fixture(){const [mounted,setMounted]=useState(true);return <><button id="host-online" onClick={()=>{offline=false;}}>fixture online</button><button id="save-ok" onClick={()=>{fail=false;}}>fixture save succeeds</button><button id="toggle" onClick={()=>setMounted(v=>!v)}>toggle settings</button>{mounted&&<ProviderSettingsPage port={port} work={work}/>}</>;}
createRoot(document.getElementById('root')!).render(<Fixture/>);
