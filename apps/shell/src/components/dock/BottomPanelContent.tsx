import { Component, type ReactNode } from 'react';
import type { BottomPanelInput } from '../../../../../packages/contracts/types.ts';
import { renderBottomPanelSafely, type BottomPanelContribution } from '../../capabilities/bottom-panels';

function PanelFailure() {
  return <p className="ws-dock__message" role="alert">此插件面板无法显示，文档不受影响。可在插件页重新启用。</p>;
}

/** React rendering isolation, not a sandbox or an OS permission boundary. */
class BottomPanelBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  render(): ReactNode { return this.state.failed ? <PanelFailure /> : this.props.children; }
}

function PanelBody({panel, model}: {panel:BottomPanelContribution;model:BottomPanelInput}) {
  const result=renderBottomPanelSafely(panel,model);
  return result.ok ? result.node as ReactNode : <PanelFailure />;
}
export function BottomPanelContent({panel,visiblePaneCount,activeProjectId}: {panel:BottomPanelContribution;visiblePaneCount:number;activeProjectId?:string|null}) {
  const model: BottomPanelInput = activeProjectId === undefined
    ? {visiblePaneCount}
    : {visiblePaneCount, activeProjectId};
  return <BottomPanelBoundary key={panel.key}><PanelBody panel={panel} model={model} /></BottomPanelBoundary>;
}
