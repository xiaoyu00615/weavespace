import type { BottomPanelInput } from '../../../packages/contracts/types.ts';
import './status-panel.css';

/** Read-only demonstration of a provider-owned view. No terminal or file operations. */
export function DockStatusPanel({visiblePaneCount}:BottomPanelInput) {
  return <div className="dock-status-panel">
    <p>可见窗格 <strong>{visiblePaneCount}</strong></p>
    <p>工作区状态 · 只读</p>
  </div>;
}
