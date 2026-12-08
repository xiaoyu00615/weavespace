import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { WorkspaceProvider } from './state/WorkspaceContext';
import { CapabilityProvider, useCapabilities } from './capabilities/CapabilityContext';
import { SideDock } from './components/side-dock/SideDock';
import { PluginPanel } from './components/PluginPanel';
import './styles/shell.css';
const id='review.lifecycle', cap='workspace.side-panel';
let busy=true, stops=0;
let releaseActivation: (()=>void)|undefined;
let releaseDeactivation: (()=>void)|undefined;
function Fixture(){
  const {ready,registry,setEnabled}=useCapabilities();
  const [outcome,setOutcome]=useState('');
  const [allowed,setAllowed]=useState(false);
  const register=()=>{
    const result=registry.runtime.register({
      id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[cap],
      requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}
    },{
      canDeactivate:()=>!busy,
      activate:()=>new Promise<void>(resolve=>{releaseActivation=resolve;}),
      deactivate:()=>{stops++;return new Promise<void>(resolve=>{releaseDeactivation=resolve;});},
      capabilities:{[cap]:{id:'panel',title:'Lifecycle',order:-50,apiVersion:1,render:()=> <section data-lifecycle-view="true"><h2>Lifecycle plugin</h2></section>}}
    });
    if(!result.ok)throw Error('fixture registration failed');
  };
  const direct=(enabled:boolean)=>{setOutcome('pending');void setEnabled(id,enabled).then(result=>setOutcome(result.ok?'ok':result.errorCode??'error'));};
  return <div data-lifecycle-ready={ready}>
    <button id="register" onClick={register}>Register</button>
    <button id="direct-start" onClick={()=>direct(true)}>Direct start</button>
    <button id="direct-stop" onClick={()=>direct(false)}>Direct stop</button>
    <button id="allow" onClick={()=>{busy=false;setAllowed(true);}}>Allow stop</button>
    <button id="release-start" onClick={()=>{releaseActivation?.();releaseActivation=undefined;}}>Release activation</button>
    <button id="release-stop" onClick={()=>{releaseDeactivation?.();releaseDeactivation=undefined;}}>Release deactivation</button>
    <output id="outcome" data-allowed={allowed}>{outcome}</output>
    <button id="stop-count" onClick={e=>{e.currentTarget.textContent=String(stops);}}>Stop count</button>
    <PluginPanel/>
    <div style={{display:'grid',gridTemplateColumns:'52px 200px 1fr 300px',height:500}}>
      <SideDock projectVisible dockId="lifecycle-dock"/>
    </div>
  </div>;
}
createRoot(document.querySelector('#root')!).render(<WorkspaceProvider><CapabilityProvider><Fixture/></CapabilityProvider></WorkspaceProvider>);
