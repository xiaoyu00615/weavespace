import { useId, useLayoutEffect, useRef, useState } from 'react';
import { DEFAULT_PROJECT_WIDTH } from './project-sidebar-size';
import {
  getBrowserPreferenceStorage,
  readProjectSidebarWidth,
  writeProjectSidebarWidth,
} from '../preferences/workbench-preferences.ts';
import { computeSideDockGeometry, DEFAULT_SIDE_WIDTH } from './side-dock-size';
import { useSideDockLayout } from './use-side-dock-layout';
import { CommandPalette } from '../commands/command-palette';
import { useCommandPalette } from '../commands/use-command-palette';
import { SideDock } from '../components/side-dock/SideDock';
import { SideDockResize } from '../components/side-dock/SideDockResize';
import { ConflictBanner } from '../components/ConflictBanner';
import { DocumentToolbar } from '../components/DocumentToolbar';
import { DocumentToolsHost, DocumentToolsProvider } from '../document-tools/DocumentToolsHost';
import { useCapabilities, usePrimaryPages } from '../capabilities/CapabilityContext';
import { findActiveCorePage, isMigratedCoreAlias, resolvePrimaryNavKey } from '../capabilities/primary-pages.ts';
import { PrimaryPageContent } from '../components/PrimaryPageContent';
import { GlobalNav } from '../components/GlobalNav';
import { ProjectList } from '../components/ProjectList';
import { ProjectTree } from '../components/ProjectTree';
import { QuickFilePanel } from '../components/QuickFilePanel';
import { QuickFilePreview } from '../components/QuickFilePreview';
import { ProjectPreviewPane } from '../components/ProjectPreviewPane.tsx';
import { useProjectPreview } from '../state/ProjectPreviewContext.tsx';
import { SplitWorkspace } from '../components/SplitWorkspace';
import { StatusBar } from '../components/StatusBar';
import { BottomDock } from '../components/dock/BottomDock';
import { WorkbenchSectionPage } from '../components/WorkbenchSectionPage';
import { OpenedDocumentsBar } from '../components/OpenedDocumentsBar';
import { isQuickFileVisible, useQuickFile } from '../state/QuickFileContext';
import { useWorkspace } from '../state/WorkspaceContext';

/**
 * 五区外壳：全局导航 | 项目树 | 主工作区（工具栏 + 标签 + 窗格） | 辅助面板。
 * 布局用 CSS Grid 表达，各区域是独立组件，可单独替换而不影响其余部分。
 */
export function ShellLayout() {
  const { state, dispatch } = useWorkspace();
  const {ready,registry}=useCapabilities();
  const primaryPages=usePrimaryPages();
  const navKey=resolvePrimaryNavKey(primaryPages,state.navKey);
  const primaryPage=isMigratedCoreAlias(navKey)
    ?findActiveCorePage(primaryPages,navKey)
    :primaryPages.find(p=>p.key===navKey);
  useLayoutEffect(()=>{if(ready)registry.diagnostics?.recordNavigation(navKey);},[ready,registry,navKey]);
  useLayoutEffect(()=>{
   if(ready&&navKey!==state.navKey){dispatch({type:'SET_NAV_KEY',key:navKey});document.getElementById('workbench-nav-projects')?.focus();}
  },[ready,navKey,state.navKey,dispatch]);
  const quick = useQuickFile();
  const projectPreview = useProjectPreview();
  const { dialogRef, openCommands, closeCommands, restoreFocus } = useCommandPalette();
  // Quick File 只接管工作区那一块；标签、队列、草稿与项目树都不受影响
  const quickVisible = isQuickFileVisible(quick.state);

  const shell = useRef<HTMLDivElement>(null);
  const sidebarId = useId();
  const [shellWidth, setShellWidth] = useState(() => window.innerWidth);
  const [preferredWidth, setPreferredWidth] = useState(() => readProjectSidebarWidth(getBrowserPreferenceStorage()));
  const preferredWidthRef = useRef(preferredWidth);
  const sideLayout = useSideDockLayout();
  const rightPreferred = sideLayout.snapshot.preferredWidth;
  const [priority, setPriority] = useState<'left' | 'right'>('left');
  const [resizing, setResizing] = useState(false);
  const [rightResizing, setRightResizing] = useState(false);
  const rightId = useId();
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const root = shell.current;
    if (!root) return;
    const measure = () => setShellWidth(root.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const onProjects = navKey === 'projects';
  // A removed separator may never receive lostpointercapture. Clear the parent-owned
  // drag transaction on hide/collapse, before the browser can paint stale resize state.
  useLayoutEffect(() => {
    if (!onProjects || state.treeCollapsed) {
      if (drag.current) writeProjectSidebarWidth(getBrowserPreferenceStorage(), preferredWidthRef.current);
      drag.current = null;
      setResizing(false);
    }
  }, [onProjects, state.treeCollapsed]);
  const geometry = computeSideDockGeometry({
    shellWidth, navWidth: state.navCollapsed ? 52 : 120,
    leftPreferred: preferredWidth, rightPreferred,
    leftCollapsed: state.treeCollapsed, rightCollapsed: state.auxCollapsed,
    projectVisible: onProjects, priority,
  });
  const sidebarWidth = geometry.left;
  const bounds = { min: geometry.leftMin, max: geometry.leftMax };
  const columns = onProjects
    ? [geometry.nav + 'px', geometry.left + 'px', 'minmax(0, 1fr)', geometry.right + 'px'].join(' ')
    : geometry.nav + 'px minmax(0, 1fr)';
  const changeLeft = (width: number) => {
    const next = Math.max(bounds.min, Math.min(Math.round(width), bounds.max));
    setPriority('left');
    preferredWidthRef.current = next;
    setPreferredWidth(next);
    return next;
  };
  const changeRight = (width: number) => {
    setPriority('right');
    sideLayout.resize(Math.max(geometry.rightMin, Math.min(Math.round(width), geometry.rightMax)));
  };

  const stopResize = (pointerId: number) => {
    if (drag.current?.pointerId !== pointerId) return;
    drag.current = null;
    setResizing(false);
    writeProjectSidebarWidth(getBrowserPreferenceStorage(), preferredWidthRef.current);
  };

  return (
    <div className="shell" ref={shell} data-resizing-project={resizing || undefined} data-resizing-side={rightResizing || undefined}
      style={{ gridTemplateColumns: columns }}>
      <GlobalNav onOpenCommands={openCommands} />
      {/* Keep Project components mounted so tab, editor and Quick File state survives navigation. */}
      <div className="project-workspace" hidden={!onProjects}>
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

        {onProjects && !state.treeCollapsed && (
          <div
            className="side__resize"
            role="separator"
            tabIndex={0}
            aria-label="调整左侧项目区宽度"
            aria-orientation="vertical"
            aria-controls={sidebarId}
            aria-valuemin={bounds.min}
            aria-valuemax={bounds.max}
            aria-valuenow={sidebarWidth}
            aria-valuetext={`${sidebarWidth} 像素`}
            title="拖动调整项目区宽度 · 双击恢复默认"
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0 || drag.current) return;
              event.preventDefault();
              const handle = event.currentTarget;
              handle.focus({ preventScroll: true });
              handle.setPointerCapture(event.pointerId);
              drag.current = { pointerId: event.pointerId, x: event.clientX, width: sidebarWidth };
              setPriority('left');
              setResizing(true);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (start?.pointerId !== event.pointerId) return;
              changeLeft(start.width + event.clientX - start.x);
            }}
            onPointerUp={(event) => stopResize(event.pointerId)}
            onPointerCancel={(event) => stopResize(event.pointerId)}
            onLostPointerCapture={(event) => stopResize(event.pointerId)}
            onDoubleClick={() => {
              setPriority('left');
              preferredWidthRef.current = DEFAULT_PROJECT_WIDTH;
              setPreferredWidth(DEFAULT_PROJECT_WIDTH);
              writeProjectSidebarWidth(getBrowserPreferenceStorage(), DEFAULT_PROJECT_WIDTH);
            }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              const step = event.shiftKey ? 40 : 10;
              const next = event.key === 'ArrowLeft' ? sidebarWidth - step
                : event.key === 'ArrowRight' ? sidebarWidth + step
                : event.key === 'Home' ? bounds.min
                : event.key === 'End' ? bounds.max
                : null;
              if (next === null) return;
              event.preventDefault();
              const width = changeLeft(next);
              writeProjectSidebarWidth(getBrowserPreferenceStorage(), width);
            }}
          />
        )}

        <main className="main">
          <DocumentToolsProvider blocked={!onProjects || quickVisible || !!projectPreview.state}>
          <DocumentToolbar documentSwitcher={<OpenedDocumentsBar />} />
          <DocumentToolsHost />
          <div className="ws-dock-workspace">
            <ConflictBanner />
            <div className="ws-dock-content">
              {projectPreview.state ? <ProjectPreviewPane /> : quickVisible ? <QuickFilePreview /> : <SplitWorkspace />}
            </div>
            <BottomDock projectVisible={onProjects} />
          </div>
          </DocumentToolsProvider>
        </main>

        <SideDock projectVisible={onProjects} dockId={rightId} selection={{requested:sideLayout.snapshot.selectedKey,select:sideLayout.select}} />
        {onProjects && !state.auxCollapsed && <SideDockResize key={sideLayout.snapshot.generation} dockId={rightId}
          width={geometry.right} min={geometry.rightMin} max={geometry.rightMax}
          onChange={changeRight} onReset={() => { setPriority('right'); sideLayout.resize(DEFAULT_SIDE_WIDTH); }}
          onResizing={setRightResizing} />}
        <StatusBar />
      </div>
      {navKey !== 'projects' && (navKey==='plugins'?<WorkbenchSectionPage key={navKey} section={navKey}/>:primaryPage?<PrimaryPageContent key={primaryPage.key} page={primaryPage}/>:null)}
      <CommandPalette dialogRef={dialogRef} closeCommands={closeCommands} restoreFocus={restoreFocus} />
    </div>
  );
}
