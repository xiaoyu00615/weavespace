import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { WorkspaceProvider, useWorkspace } from './state/WorkspaceContext';
import { CapabilityProvider, useCapabilities } from './capabilities/CapabilityContext';
import { SideDock } from './components/side-dock/SideDock';
import './styles/shell.css';
const native='workspace.side-panel',legacy='workspace.context-panel';
const counts:Record<string,number>={};
function View({name}:{name:string}){
  useEffect(()=>{counts[name]=(counts[name]??0)+1;return()=>{counts[name]--;};},[name]);
  return <section data-fixture-view={name}><h2>{name} custom header</h2><button data-fixture-action={name}>Tool</button><input aria-label={name+' input'}/></section>;
}
function Broken():never{throw Error('fixture private deep exception');}
const defs=[
 {id:'alpha',title:'Alpha',order:-50,cap:native,render:()=> <View name="alpha"/>},
 {id:'beta',title:'Beta',order:-40,cap:native,render:()=> <View name="beta"/>},
 {id:'legacy',title:'Legacy',order:-30,cap:legacy,render:()=> <View name="legacy"/>},
 {id:'sync',title:'Sync',order:-20,cap:native,render:()=>{throw Error('fixture private sync exception');}},
 {id:'deep',title:'Deep',order:-10,cap:native,render:()=> <Broken/>},
];
function Fixture(){
  const {ready,registry,toggle}=useCapabilities();
  const {state,dispatch}=useWorkspace();
  const [installed,setInstalled]=useState(false);
  const [status,setStatus]=useState('starting');
  const once=useRef(false);
  useEffect(()=>{
    if(!ready||once.current)return;once.current=true;
    void(async()=>{
      for(const d of defs){
        const id='review.'+d.id;
        const result=registry.runtime.register({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[d.cap],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}},{capabilities:{[d.cap]:{id:'panel',title:d.title,order:d.order,apiVersion:1,render:d.render}}});
        if(!result.ok)throw Error('register '+id);
        await toggle(id,true);
        if(!registry.isActive(id))throw Error('activate '+id);
      }
      setInstalled(true);setStatus('ready');
    })().catch(e=>setStatus(String(e)));
  },[ready,registry,toggle]);
  return <div data-review-status={status}>
    <input id="outside" aria-label="Outside editor"/>
    <button id="hide" onClick={()=>dispatch({type:'SET_NAV_KEY',key:'plugins'})}>Hide</button>
    <button id="show" onClick={()=>dispatch({type:'SET_NAV_KEY',key:'projects'})}>Show</button>
    {installed&&defs.map(d=><button key={d.id} id={'toggle-'+d.id} onClick={()=>void toggle('review.'+d.id,!registry.isActive('review.'+d.id))}>{d.title}</button>)}
    <button id="summary-off" onClick={()=>void toggle('weavespace.workspace-summary',false)}>Summary off</button>
    <button id="counter" onClick={e=>{e.currentTarget.textContent=String(Number(e.currentTarget.textContent)+1);}}>0</button>
    <button id="counts" onClick={e=>{e.currentTarget.textContent=JSON.stringify(counts);}}>Counts</button>
    <div style={{display:'grid',gridTemplateColumns:'52px 200px 1fr 300px',height:500}}>
      <SideDock projectVisible={state.navKey==='projects'} dockId="review-dock"/>
    </div>
  </div>;
}
createRoot(document.querySelector('#root')!).render(<WorkspaceProvider><CapabilityProvider><Fixture/></CapabilityProvider></WorkspaceProvider>);
