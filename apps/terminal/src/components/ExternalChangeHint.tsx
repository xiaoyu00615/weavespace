import { TERMINAL_COPY } from '../terminal-input.ts';

/** Pure fixed-copy notice: no inputs, state, storage, network or bridge. */
export function ExternalChangeHint() {
  return (
    <p
      className="ws-terminal__external-hint"
      data-testid="terminal-external-hint"
      role="note"
    >
      {TERMINAL_COPY.externalChangeHint}
    </p>
  );
}
