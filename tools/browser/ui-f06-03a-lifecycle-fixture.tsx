import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { ShellLayout } from './layout/ShellLayout';
import { DocumentActionsProvider } from './state/DocumentActionsContext';
import { TrashProvider } from './state/TrashContext';
import { WorkspaceProvider } from './state/WorkspaceContext';
import { CapabilityProvider, useCapabilities } from './capabilities/CapabilityContext';
import { SideDock } from './components/side-dock/SideDock';
import { BottomDock } from './components/dock/BottomDock';
import { EMPTY_WORKBENCH_REGION_PANELS } from './capabilities/workbench-region-panels';
import { PluginPanel } from './components/PluginPanel';
import { createShellCapabilityRegistry } from './capabilities/registry';
import {resolvePrimaryNavKey,type PrimaryPageContribution} from './capabilities/primary-pages';
import { PrimaryPageContent } from './components/PrimaryPageContent';
import { WorkbenchPageFrame } from './components/WorkbenchPageFrame';
import './styles/shell.css';
const id='review.lifecycle', cap='workspace.side-panel';
// Offline fixture has no Host; inject the trusted idle guard port so the
// existing enable/reload/disable lifecycle assertions keep their exact meaning.
const idleTerminalGuard={check:async()=>({ok:true as const,decision:'allow' as const,reason:'idle' as const}),canDeactivate:()=>true,noteActivated(){}};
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
async function probeProtectedWorkbench(){
 const owner='weavespace.project-workbench',key='plugin:weavespace.project-workbench:projects',primary='workspace.primary-page';
 let writes=0,renders=0;
 const port={renderProjectWorkbenchPage:()=>{renders++;return null;}};
 const preferences={get:(id:string)=>id===owner?false:undefined,set:()=>{writes++;return true;}};
 const actual=createShellCapabilityRegistry({...port,preferences,disabled:[owner]});
 const before=actual.installedPrimaryPages().filter(p=>p.owner===owner).length;
 await actual.start();
 const rows=actual.primaryPages().filter(p=>p.owner===owner);
 const activeBefore=actual.isActive(owner),protectedPage=(actual.list().find(p=>p.pluginId===owner) as {protectedPage?:boolean}|undefined)?.protectedPage===true;
 const stopped=await actual.setEnabled(owner,false);
 const normal=await actual.runtime.deactivate(owner);
 const forced=await actual.runtime.deactivate(owner,{force:true});
 const headless=createShellCapabilityRegistry();await headless.start();
 const manifest={id:owner,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[primary],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}};
 const module={capabilities:{[primary]:{id:'projects',title:'Spoof',position:'top',order:0,apiVersion:1,render:()=>null}}};
 const spoof=createShellCapabilityRegistry({extraPlugins:[{manifest,module}]});await spoof.start();
 const fake=spoof.primaryPages().filter(p=>p.owner===owner);
 const fakeRoute=resolvePrimaryNavKey(fake,key);
 const fakeStop=await spoof.setEnabled(owner,false);
 const snapshot=actual.workbenchRegionPanels(),projection=actual.pageRegionPlacements();
 // Separate real registry instance: no global storage or terminal process.
 const terminal='weavespace.terminal',terminalKey=terminal+':terminal';
 let terminalPreference:boolean|undefined,allowWrite=true;
 const terminalRegistry=createShellCapabilityRegistry({...port,terminalDeactivationGuard:idleTerminalGuard,preferences:{get:id=>id===terminal?terminalPreference:undefined,set(id,value){if(id!==terminal||!allowWrite)return false;terminalPreference=value;return true;}}});
 await terminalRegistry.start();
 const facts=()=>({rows:terminalRegistry.list().filter(p=>p.pluginId===terminal).length,active:terminalRegistry.isActive(terminal),declared:terminalRegistry.pluginCatalogFacts().declarations.filter(p=>p.pluginId===terminal).length,placed:terminalRegistry.workbenchRegionPanels().bottom.panels.filter(p=>p.key===terminalKey).length});
 const terminalBefore=facts();
 allowWrite=false;
 const denied=await terminalRegistry.setEnabled(terminal,true),terminalDenied=facts();
 allowWrite=true;
 const started=await terminalRegistry.setEnabled(terminal,true),terminalActive=facts();
 const stoppedTerminal=await terminalRegistry.setEnabled(terminal,false),terminalStopped=facts();
 const terminalFacts={before:terminalBefore,denied:terminalDenied,deniedCode:denied.errorCode,started:started.ok,active:terminalActive,stopped:stoppedTerminal.ok,after:terminalStopped,saved:terminalPreference,dsh:terminalRegistry.isActive('weavespace.dsh-ai')};
 const regionFacts={side:snapshot.side.region?.id,bottom:snapshot.bottom.region?.id,sideKeys:snapshot.side.panels.map(p=>p.key),bottomKeys:snapshot.bottom.panels.map(p=>p.key),tuples:snapshot.projection.placements.map(p=>p.key),sameProjection:JSON.stringify(snapshot.projection)===JSON.stringify(projection),headlessRegions:headless.workbenchRegionPanels().projection.placements.length,spoofRegions:spoof.workbenchRegionPanels().projection.placements.length};
 // P08: exercise actual Registry allocation after the unchanged P06B controls.
 const bottomCap='workspace.bottom-panel';
 let bottomRenders=0;
 for(let i=0;i<6;i++){
  const id='review.bottom'+i;
  const result=actual.runtime.register({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[bottomCap],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}},{
   capabilities:{[bottomCap]:{id:'status',title:id,order:i+1,apiVersion:1,render:()=>{bottomRenders++;return null;},...(i===5?{placements:[{pageKey:key,regionId:'bottom-dock',order:-10}]}:{})}}
  });
  if(!result.ok||(await actual.runtime.activate(id))?.status!=='ACTIVE')throw Error('P08 fixture registration/activation failed '+id);
 }
 const allocation=actual.workbenchRegionPanels(),catalog=actual.pluginCatalogFacts(),legacy=actual.bottomPanels();
 const catalogAllocation={mount:allocation.bottom.panels.map(p=>p.key),legacy:legacy.map(p=>p.key),accepted:allocation.projection.placements,rejected:allocation.projection.rejected,catalogAccepted:catalog.projection.placements,catalogRejected:catalog.projection.rejected,bottomRenders};
 return {catalogAllocation,regionFacts,terminalFacts,before,count:rows.length,activeBefore,nav:rows[0]?.navKey,protectedPage,renders,writes,stopped:stopped.ok,stopCode:stopped.errorCode??null,normal:normal.ok,normalCode:normal.errorCode??null,forced:forced.ok,forceCode:forced.errorCode??null,activeAfter:actual.isActive(owner),headless:headless.list().some(p=>p.pluginId===owner),fakeCount:fake.length,fakeRoute,fakeStop:fakeStop.ok,dsh:actual.isActive('weavespace.dsh-ai')};
}
/** Only the test supplies a faulty/missing render port; use the real Shell and providers. */
function WorkbenchRecoveryFixture({mode,close}:{mode:'missing'|'fault';close():void}){
 const broken=useRef(true);
 const render=mode==='fault'?()=>{if(broken.current)throw Error('P06A intentional render-port failure');return <div data-p06a-recovered="true">Recovered fixture contribution</div>;}:undefined;
 return <div style={{position:'fixed',inset:0}}>
  <div style={{position:'fixed',right:8,bottom:2,zIndex:9999}}>
   <button id="p06a-release-fault" onClick={()=>{broken.current=false;}}>Release fault</button>
   <button id="p06a-close-recovery" onClick={close}>Close recovery fixture</button>
  </div>
  <WorkspaceProvider><CapabilityProvider renderProjectWorkbenchPage={render} renderPluginManagerPage={()=><PluginPanel/>}><DocumentActionsProvider><TrashProvider>
   <ShellLayout/>
  </TrashProvider></DocumentActionsProvider></CapabilityProvider></WorkspaceProvider>
 </div>;
}
/** Isolated manager failure injection around the real Shell, Registry and page boundary. */
function PluginManagerRecoveryFixture({mode,close}:{mode:'missing'|'fault';close():void}){
 const broken=useRef(true);
 const render=mode==='fault'?()=>{if(broken.current)throw Error('P07C04 intentional manager render failure');return <div data-p07c04-manager-rendered="true">Trusted manager recovered</div>;}:undefined;
 return <div style={{position:'fixed',inset:0}}>
  <div style={{position:'fixed',right:8,bottom:2,zIndex:9999}}>
   <button id="p07c04-release-fault" onClick={()=>{broken.current=false;}}>Release manager fault</button>
   <button id="p07c04-close" onClick={close}>Close manager recovery fixture</button>
  </div>
  <WorkspaceProvider><CapabilityProvider renderPluginManagerPage={render}><DocumentActionsProvider><TrashProvider>
   <ShellLayout/>
  </TrashProvider></DocumentActionsProvider></CapabilityProvider></WorkspaceProvider>
 </div>;
}
function Fixture(){
  const {ready,registry,setEnabled}=useCapabilities();
  const [outcome,setOutcome]=useState('');
  const [p06aResult,setP06aResult]=useState('');
  const runP06a=()=>{setP06aResult('pending');void probeProtectedWorkbench().then(result=>setP06aResult(JSON.stringify(result)),error=>setP06aResult(String(error)));};
  const [allowed,setAllowed]=useState(false);
  const [catalogFrame,setCatalogFrame]=useState(false);
  const [terminalFrame,setTerminalFrame]=useState<'catalog'|'dock'|null>(null);
  const [bindingProbe,setBindingProbe]=useState<'off'|'legacy'|'empty'>('off');
  const [recoveryMode,setRecoveryMode]=useState<'missing'|'fault'|null>(null);
  const [managerRecoveryMode,setManagerRecoveryMode]=useState<'missing'|'fault'|null>(null);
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
  if(recoveryMode)return <WorkbenchRecoveryFixture key={recoveryMode} mode={recoveryMode} close={()=>setRecoveryMode(null)}/>;
  if(managerRecoveryMode)return <PluginManagerRecoveryFixture key={managerRecoveryMode} mode={managerRecoveryMode} close={()=>setManagerRecoveryMode(null)}/>;
  if(terminalFrame)return <div data-lifecycle-ready={ready} style={{position:'fixed',inset:0,display:'grid',gridTemplateRows:'36px minmax(0,1fr)',overflow:'hidden'}}>
    <div><button id="terminal-catalog" onClick={()=>setTerminalFrame('catalog')}>Catalog</button><button id="terminal-dock" onClick={()=>setTerminalFrame('dock')}>Dock</button></div>
    {terminalFrame==='catalog'
      ? <div style={{minHeight:0,display:'grid',gridTemplateColumns:'52px minmax(0,1fr)',gridTemplateRows:'minmax(0,1fr)',overflow:'hidden'}}><WorkbenchPageFrame title="插件" description="终端插件测试夹具" identity="terminal-catalog-fixture" kind="plugins"><PluginPanel/></WorkbenchPageFrame></div>
      : <div style={{display:'flex',flexDirection:'column',minHeight:0,overflow:'hidden'}}><div style={{flex:1,minHeight:0}}/><BottomDock projectVisible/></div>}
  </div>;
  if(catalogFrame)return <div data-lifecycle-ready={ready} style={{height:'100%',display:'grid',gridTemplateColumns:'52px minmax(0,1fr)',gridTemplateRows:'minmax(0,1fr)',overflow:'hidden'}}><WorkbenchPageFrame title="插件" description="目录布局测试夹具" identity="plugins-fixture" kind="plugins"><PluginPanel/></WorkbenchPageFrame></div>;
  return <div data-lifecycle-ready={ready}>
    <button id="p06a-probe" onClick={runP06a}>Protected workbench probe</button>
    <output id="p06a-result">{p06aResult}</output>
    <button id="p02-probe" onClick={runP02}>Primary registry probe</button>
    <output id="p02-result">{p02Result}</output>
    {p02Pages.length>0&&<div data-p02-fixture="true">
      <button id="p02-bad" onClick={()=>setP02Selected('review.primary-bad')}>Broken page</button>
      <button id="p02-good" onClick={()=>setP02Selected('review.primary-good')}>Healthy page</button>
      <button id="p02-close" onClick={()=>{setP02Selected('');setP02Pages([]);}}>Close probe</button>
      {selectedPage&&<PrimaryPageContent page={selectedPage}/>}
    </div>}
    <button id="p06a-missing" onClick={()=>setRecoveryMode('missing')}>Missing workbench</button>
    <button id="p06a-fault" onClick={()=>setRecoveryMode('fault')}>Faulted workbench</button>
    <button id="p07c04-missing" onClick={()=>setManagerRecoveryMode('missing')}>Missing plugin manager</button>
    <button id="p07c04-fault" onClick={()=>setManagerRecoveryMode('fault')}>Faulted plugin manager</button>
    <button id="p06b-legacy" onClick={()=>setBindingProbe('legacy')}>Legacy binding control</button>
    <button id="p06b-empty" onClick={()=>setBindingProbe('empty')}>Empty region binding</button>
    <button id="p06b-close" onClick={()=>setBindingProbe('off')}>Close region probe</button>
    <button id="catalog-frame" onClick={openCatalogFrame}>Open catalog layout fixture</button>
    <button id="terminal-frame" onClick={()=>setTerminalFrame('catalog')}>Open terminal layout fixture</button>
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
      <SideDock projectVisible dockId="lifecycle-dock" regionBinding={bindingProbe==='empty'?EMPTY_WORKBENCH_REGION_PANELS.side:undefined}/>
    </div>
    {bindingProbe!=='off'&&<BottomDock projectVisible regionBinding={bindingProbe==='empty'?EMPTY_WORKBENCH_REGION_PANELS.bottom:undefined}/> }
  </div>;
}
createRoot(document.querySelector('#root')!).render(<WorkspaceProvider><CapabilityProvider terminalDeactivationGuard={idleTerminalGuard}><Fixture/></CapabilityProvider></WorkspaceProvider>);
