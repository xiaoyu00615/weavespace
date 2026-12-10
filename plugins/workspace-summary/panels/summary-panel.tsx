import './summary-panel.css';
export function SummaryPanel({visiblePaneCount}:{visiblePaneCount:number}){
  return <section className="ws-summary-panel"><h2>窗格概览</h2><p>可见窗格：{visiblePaneCount} 个</p></section>;
}
