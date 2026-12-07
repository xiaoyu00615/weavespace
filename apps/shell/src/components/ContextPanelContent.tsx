import { Component, type ReactNode } from 'react';
import type { ContextPanelInput } from '../../../../packages/contracts/types.ts';
import { renderContextPanelSafely, type ContextPanelContribution } from '../capabilities/context-panels';

function PanelFailure() {
  return <p className="aux__note" role="alert">此插件面板无法显示。已有文档不受影响，可在「插件」页停用后重新启用。</p>;
}

/** Only confines React rendering failures. Trusted built-ins still run in the Shell's process. */
class ContextPanelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? <PanelFailure /> : this.props.children;
  }
}

function PanelBody({ panel, model }: { panel: ContextPanelContribution; model: ContextPanelInput }) {
  const result = renderContextPanelSafely(panel, model);
  return result.ok ? result.node as ReactNode : <PanelFailure />;
}

export function ContextPanelContent({ panel, visiblePaneCount }: { panel: ContextPanelContribution; visiblePaneCount: number }) {
  return (
    <>
      <h2 className="aux__title">{panel.title}</h2>
      <ContextPanelBoundary key={panel.key}>
        <PanelBody panel={panel} model={{ visiblePaneCount }} />
      </ContextPanelBoundary>
    </>
  );
}
