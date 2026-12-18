import { createTerminalClientModule } from './client.ts';
import { TerminalDockPanel } from './panels/terminal-dock-panel.tsx';

/** UI composition only. Uses the same contribution identity and bottom Dock. */
export function createTerminalDockViewModule() {
  return createTerminalClientModule(() => <TerminalDockPanel />);
}
