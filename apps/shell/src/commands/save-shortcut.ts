export interface SaveShortcutKeyEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly defaultPrevented: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
}

/** Recognize the platform save chord without stealing IME or already-handled keys. */
export function isSaveShortcut(event: SaveShortcutKeyEvent): boolean {
  return !event.defaultPrevented &&
    !event.altKey &&
    (event.ctrlKey || event.metaKey) &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    event.key.toLowerCase() === 's';
}
