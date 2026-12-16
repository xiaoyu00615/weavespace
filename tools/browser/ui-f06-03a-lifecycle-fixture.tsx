import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { WorkspaceProvider } from './state/WorkspaceContext';
import { CapabilityProvider, useCapabilities } from './capabilities/CapabilityContext';
import { SideDock } from './components/side-dock/SideDock';
import { PluginPanel } from './components/PluginPanel';
import { createShellCapabilityRegistry } from './capabilities/registry';
import {resolvePrimaryNavKey,type PrimaryPageContribution} from './capabilities/primary-pages';
import { PrimaryPageContent } from './components/PrimaryPageContent';
import { WorkbenchSectionPage } from './components/WorkbenchSectionPage';
import './styles/shell.css';
const id='review.lifecycle', cap='workspace.side-panel';
let busy=true, stops=0;
let releaseActivation: (()=>void)|undefined;
let releaseDeactivation: (()=>void)|undefined;
const primary='workspace.primary-page';
function BrokenPage():never{throw Error('P02 intentional React child failure');}
async function probePrimaryRegistry(){
 const descriptor={id:'projects',title:'Reserved spoof',position:'top' as const,order:0,apiVersion:1 as const};
 const provider=(owner:string,render:()=>unknown)=>({
  manifest:{id:owner,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[primary],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}},
  module:{capabilities:{[primary]:{...descriptor,render}}}
 });
 const spoof={...provider('weavespace.project-workbench',()=>null),primaryPage:descriptor};
 const r=createShellCapabilityRegistry({disabled:['weavespace.profile'],extraPlugins:[
  spoof,provider('review.primary-bad',()=> <BrokenPage/>),
  provider('review.primary-good',()=> <div data-p02-good="true">Healthy page</div>)
 ]});
 const profile='weavespace.profile';
 function check(ok:unknown,label:string){if(!ok)throw Error(label);}
 const installed=()=>r.installedPrimaryPages().filter(p=>p.owner===profile);
 const active=()=>r.primaryPages().filter(p=>p.owner===profile);
 check(installed().length===1&&!('render' in installed()[0]),'prestart installed profile descriptor');
 check(active().length===0,'prestart active empty');
 await r.start();
 check(active().length===0&&installed().length===1,'disabled profile remains installed');
 const forged=r.primaryPages().find(p=>p.owner===spoof.manifest.id);
 check(forged?.navKey==='plugin:weavespace.project-workbench:projects','extra provider cannot obtain core alias');
 check(!r.installedPrimaryPages().some(p=>p.owner===spoof.manifest.id),'extra metadata not trusted');
 check(r.runtime.status('weavespace.dsh-ai')?.status!=='ACTIVE','DSH stays off');
 check((await r.setEnabled(profile,true)).ok,'profile start');
 const live=active()[0],meta=installed()[0];
 check(active().length===1&&live.key===meta.key&&live.title===meta.title&&live.iconPath===meta.iconPath,'shared descriptor matches active');
 check((await r.setEnabled(profile,false)).ok&&active().length===0&&installed().length===1,'profile stop retains descriptor');
 // Exercise the exact diagnostic owner through the real Shell registry, including
 // persistence refusal and direct stop while its route is selected.
 const diagnostic='weavespace.diagnostics-page';let saved:boolean|undefined,canWrite=false,renders=0;
 const diag=createShellCapabilityRegistry({renderDiagnosticsPage:()=>{renders++;return null;},
  preferences:{get:id=>id===diagnostic?saved:undefined,set(id,enabled){if(id!==diagnostic||!canWrite)return false;saved=enabled;return true;}}});
 await diag.start();
 check(diag.isActive(diagnostic)&&diag.primaryPages().filter(p=>p.owner===diagnostic).length===1&&renders===0,'P05A actual registry default active, discovery never renders');
 const rejected=await diag.setEnabled(diagnostic,false);
 check(!rejected.ok&&rejected.errorCode==='ERR_PLUGIN_PREFERENCE_UNAVAILABLE'&&diag.isActive(diagnostic)&&saved===undefined,'P05A failed preference write leaves page active');
 canWrite=true;
 check((await diag.setEnabled(diagnostic,false)).ok&&saved===false&&resolvePrimaryNavKey(diag.primaryPages(),'diagnostics')==='projects','P05A direct registry stop withdraws selected alias');
 check((await diag.setEnabled(diagnostic,true)).ok&&saved===true&&resolvePrimaryNavKey(diag.primaryPages(),'diagnostics')==='diagnostics','P05A reenable restores exact route');
 check(!diag.isActive('weavespace.dsh-ai')&&renders===0,'P05A DSH off and no discovery render');
 console.log('P05A registry direct stop and preference refusal PASS');
 return r.primaryPages().filter(p=>p.owner==='review.primary-bad'||p.owner==='review.primary-good');
}
function Fixture(){
  const {ready,registry,setEnabled}=useCapabilities();
  const [outcome,setOutcome]=useState('');
  const [allowed,setAllowed]=useState(false);
  const [catalogFrame,setCatalogFrame]=useState(false);
  const [p02Result,setP02Result]=useState('');
  const [p02Pages,setP02Pages]=useState<readonly PrimaryPageContribution[]>([]);
  const [p02Selected,setP02Selected]=useState('');
  const selectedPage=p02Pages.find(p=>p.owner===p02Selected);
  const runP02=()=>{setP02Result('pending');void probePrimaryRegistry().then(pages=>{setP02Pages(pages);setP02Result('PASS');},error=>setP02Result(String(error)));};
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
  const openCatalogFrame=()=>{
    for(let i=0;i<32;i++){
      const owner='review.catalog-'+String(i).padStart(2,'0');
      const result=registry.runtime.register({
        id:owner,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[cap],
        requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}
      },{capabilities:{[cap]:{id:'panel',title:owner,order:i,apiVersion:1,render:()=>null}}});
      if(!result.ok)throw Error('catalog fixture registration failed');
    }
    setCatalogFrame(true);
  };
  if(catalogFrame)return <div data-lifecycle-ready={ready} style={{height:'100%',display:'grid',gridTemplateColumns:'52px minmax(0,1fr)',gridTemplateRows:'minmax(0,1fr)',overflow:'hidden'}}><WorkbenchSectionPage section="plugins"/></div>;
  return <div data-lifecycle-ready={ready}>
    <button id="p02-probe" onClick={runP02}>Primary registry probe</button>
    <output id="p02-result">{p02Result}</output>
    {p02Pages.length>0&&<div data-p02-fixture="true">
      <button id="p02-bad" onClick={()=>setP02Selected('review.primary-bad')}>Broken page</button>
      <button id="p02-good" onClick={()=>setP02Selected('review.primary-good')}>Healthy page</button>
      <button id="p02-close" onClick={()=>{setP02Selected('');setP02Pages([]);}}>Close probe</button>
      {selectedPage&&<PrimaryPageContent page={selectedPage}/>}
    </div>}
    <button id="catalog-frame" onClick={openCatalogFrame}>Open catalog layout fixture</button>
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
