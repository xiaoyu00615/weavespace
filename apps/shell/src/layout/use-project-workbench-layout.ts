import {useId,useLayoutEffect,useRef,useState} from 'react';
import { DEFAULT_PROJECT_WIDTH } from './project-sidebar-size';
import {
  getBrowserPreferenceStorage,
  readProjectSidebarWidth,
  writeProjectSidebarWidth,
} from '../preferences/workbench-preferences.ts';
import { computeSideDockGeometry, DEFAULT_SIDE_WIDTH } from './side-dock-size';
import { useSideDockLayout } from './use-side-dock-layout';
import {useWorkspace} from '../state/WorkspaceContext';

/** The single existing grid/resize owner, extracted without changing its geometry. */
export function useProjectWorkbenchLayout(onProjects:boolean){
  const {state}=useWorkspace();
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

  return {shell,sidebarId,rightId,sideLayout,geometry,sidebarWidth,bounds,columns,resizing,rightResizing,drag,changeLeft,changeRight,stopResize,setPriority,setResizing,setRightResizing,preferredWidthRef,setPreferredWidth,onProjects};
}
