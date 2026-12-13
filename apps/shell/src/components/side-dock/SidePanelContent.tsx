import { Component, type ReactNode } from 'react';
import { renderSidePanelSafely, type SidePanelContribution } from '../../capabilities/side-panels';
import { ContextPanelContent } from '../ContextPanelContent';
function Failure(){return <p role="alert" className="ws-side-dock__message">此插件面板无法显示。可在插件页重新启用。</p>;}
/** React error containment only, not a sandbox. */
class SidePanelBoundary extends Component<{children:ReactNode},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render():ReactNode{return this.state.failed?<Failure/>:this.props.children;}
}
function NativeBody({panel,visiblePaneCount,openSettings}:{panel:SidePanelContribution;visiblePaneCount:number;openSettings?:()=>void}){
  const result=renderSidePanelSafely(panel,{visiblePaneCount,openSettings});
  return result.ok?result.node as ReactNode:<Failure/>;
}
export function SidePanelContent({panel,visiblePaneCount,openSettings}:{panel:SidePanelContribution;visiblePaneCount:number;openSettings?:()=>void}){
  return <SidePanelBoundary key={panel.key}>{panel.source==='legacy'
    ?<ContextPanelContent panel={panel} visiblePaneCount={visiblePaneCount}/>
    :<NativeBody panel={panel} visiblePaneCount={visiblePaneCount} openSettings={openSettings}/>}</SidePanelBoundary>;
}
