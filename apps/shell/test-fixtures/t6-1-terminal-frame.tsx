import { createRoot } from 'react-dom/client';
import { TerminalFrame } from '../../../plugins/terminal/ui/terminal-frame.tsx';

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');

createRoot(container).render(<TerminalFrame />);
