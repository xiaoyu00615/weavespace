import {DEFAULT_PROJECT_WIDTH} from './project-sidebar-size';
import {getBrowserPreferenceStorage,writeProjectSidebarWidth} from '../preferences/workbench-preferences.ts';
import {useProjectWorkbenchLayoutContext} from './project-workbench-layout-context';

/** Original left separator event behavior; state and geometry stay with the host. */
export function ProjectSidebarResize(){
 const {sidebarId,bounds,sidebarWidth,drag,setPriority,setResizing,changeLeft,stopResize,preferredWidthRef,setPreferredWidth}=useProjectWorkbenchLayoutContext();
 return (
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
 );
}
