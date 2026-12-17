import {useLayoutEffect,useState} from 'react';
import {CommandPalette} from '../commands/command-palette';
import {useCommandPalette} from '../commands/use-command-palette';
import {useCapabilities,usePrimaryPages} from '../capabilities/CapabilityContext';
import {findActiveCorePage,isMigratedCoreAlias,resolvePrimaryNavKey} from '../capabilities/primary-pages.ts';
import {PrimaryPageContent,RetainedPrimaryPageContent} from '../components/PrimaryPageContent';
import {GlobalNav} from '../components/GlobalNav';
import {PluginManagerRecovery} from '../components/PluginManagerRecovery';
import {ProjectWorkbenchRecovery} from '../components/ProjectWorkbenchRecovery';
import {useWorkspace} from '../state/WorkspaceContext';
import {useProjectWorkbenchLayout} from './use-project-workbench-layout';
import {ProjectWorkbenchLayoutProvider} from './project-workbench-layout-context';

/** Global navigation and one retained workbench host; business views are contributions. */
export function ShellLayout(){
 const {state,dispatch}=useWorkspace();
 const {ready,registry}=useCapabilities();
 const primaryPages=usePrimaryPages();
 const navKey=resolvePrimaryNavKey(primaryPages,state.navKey);
 const workbench=findActiveCorePage(primaryPages,'projects');
 const primaryPage=isMigratedCoreAlias(navKey)?findActiveCorePage(primaryPages,navKey):primaryPages.find(p=>p.key===navKey);
 const managerPage=findActiveCorePage(primaryPages,'plugins');
 useLayoutEffect(()=>{if(ready)registry.diagnostics?.recordNavigation(navKey);},[ready,registry,navKey]);
 useLayoutEffect(()=>{
  if(ready&&navKey!==state.navKey){dispatch({type:'SET_NAV_KEY',key:navKey});document.getElementById('workbench-nav-projects')?.focus();}
 },[ready,navKey,state.navKey,dispatch]);
 const {dialogRef,openCommands,closeCommands,restoreFocus}=useCommandPalette();
 const [failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0),[managerAttempt,setManagerAttempt]=useState(0);
 const retry=()=>{setFailed(false);setAttempt(value=>value+1);};
 const onRetryPluginManager=()=>setManagerAttempt(value=>value+1);
 const managerRecovery=<PluginManagerRecovery onRetry={onRetryPluginManager}/>;
 const onProjects=navKey==='projects';
 const available=ready&&!!workbench&&!failed;
 const layout=useProjectWorkbenchLayout(onProjects&&available);
 const recovery=<ProjectWorkbenchRecovery loading={!ready} failed={failed} onRetry={retry}/>;
 return <div className="shell" ref={layout.shell} data-resizing-project={layout.resizing||undefined} data-resizing-side={layout.rightResizing||undefined}
    style={{gridTemplateColumns:layout.columns}}>
  <GlobalNav onOpenCommands={openCommands}/>
  {/* Same root and contribution identity on every ordinary navigation/revision. */}
  <div className="project-workspace" hidden={!onProjects} data-primary-page={available?workbench?.key:undefined}>
   <ProjectWorkbenchLayoutProvider value={layout}>
    {ready&&workbench?<RetainedPrimaryPageContent key={workbench.key+':'+attempt} page={workbench} fallback={recovery} onFailure={()=>setFailed(true)}/>:recovery}
   </ProjectWorkbenchLayoutProvider>
  </div>
  {navKey!=='projects'&&(navKey==='plugins'
   ?<PrimaryPageContent key={navKey+':'+managerAttempt} page={managerPage} fallback={managerRecovery} kind="plugins" title="插件" description="查看本机已注册的插件及其能力，按需启用或停用。"/>
   :primaryPage?<PrimaryPageContent key={primaryPage.key} page={primaryPage}/>:null)}
  <CommandPalette dialogRef={dialogRef} closeCommands={closeCommands} restoreFocus={restoreFocus} projectWorkbenchAvailable={available}/>
 </div>;
}
