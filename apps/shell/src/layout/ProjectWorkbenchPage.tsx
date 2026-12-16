import { SideDock } from '../components/side-dock/SideDock';
import { SideDockResize } from '../components/side-dock/SideDockResize';
import { ConflictBanner } from '../components/ConflictBanner';
import { DocumentToolbar } from '../components/DocumentToolbar';
import { DocumentToolsHost, DocumentToolsProvider } from '../document-tools/DocumentToolsHost';
import { ProjectList } from '../components/ProjectList';
import { ProjectTree } from '../components/ProjectTree';
import { QuickFilePanel } from '../components/QuickFilePanel';
import { QuickFilePreview } from '../components/QuickFilePreview';
import { ProjectPreviewPane } from '../components/ProjectPreviewPane.tsx';
import { useProjectPreview } from '../state/ProjectPreviewContext.tsx';
import { SplitWorkspace } from '../components/SplitWorkspace';
import { StatusBar } from '../components/StatusBar';
import { BottomDock } from '../components/dock/BottomDock';
import { OpenedDocumentsBar } from '../components/OpenedDocumentsBar';
import { isQuickFileVisible, useQuickFile } from '../state/QuickFileContext';
import { useWorkspace } from '../state/WorkspaceContext';
import {useWorkbenchRegionPanels} from '../capabilities/CapabilityContext';
import {DEFAULT_SIDE_WIDTH} from './side-dock-size';
import {ProjectSidebarResize} from './ProjectSidebarResize';
import {useProjectWorkbenchLayoutContext} from './project-workbench-layout-context';

/** The only workbench business view; retained by the primary page host. */
export function ProjectWorkbenchPage(){
 const {state}=useWorkspace();
 const regions=useWorkbenchRegionPanels();
 const quick=useQuickFile(),projectPreview=useProjectPreview();
 const quickVisible=isQuickFileVisible(quick.state);
 const {onProjects,sidebarId,rightId,sideLayout,geometry,changeRight,setPriority,setRightResizing}=useProjectWorkbenchLayoutContext();
 return <>
        <div className="side" id={sidebarId}>
          <div className="side__tree">
            {state.workspaceMode === 'multi' && state.mode === 'live' ? (
              <ProjectList />
            ) : (
              <ProjectTree />
            )}
          </div>
          {!state.treeCollapsed && <QuickFilePanel />}
        </div>

        {onProjects && !state.treeCollapsed && <ProjectSidebarResize />}

        <main className="main">
          <DocumentToolsProvider blocked={!onProjects || quickVisible || !!projectPreview.state}>
          <DocumentToolbar documentSwitcher={<OpenedDocumentsBar />} />
          <DocumentToolsHost />
          <div className="ws-dock-workspace">
            <ConflictBanner />
            <div className="ws-dock-content">
              {projectPreview.state ? <ProjectPreviewPane /> : quickVisible ? <QuickFilePreview /> : <SplitWorkspace />}
            </div>
            <BottomDock regionBinding={regions.bottom} projectVisible={onProjects} />
          </div>
          </DocumentToolsProvider>
        </main>

        <SideDock regionBinding={regions.side} projectVisible={onProjects} dockId={rightId} selection={{requested:sideLayout.snapshot.selectedKey,select:sideLayout.select}} />
        {onProjects && !state.auxCollapsed && <SideDockResize key={sideLayout.snapshot.generation} dockId={rightId}
          width={geometry.right} min={geometry.rightMin} max={geometry.rightMax}
          onChange={changeRight} onReset={() => { setPriority('right'); sideLayout.resize(DEFAULT_SIDE_WIDTH); }}
          onResizing={setRightResizing} />}
        <StatusBar />
 </>;
}
