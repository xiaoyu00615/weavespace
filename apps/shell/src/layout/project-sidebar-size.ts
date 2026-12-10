export const DEFAULT_PROJECT_WIDTH = 260;
const MIN_PROJECT_WIDTH = 180;
const MAX_PROJECT_WIDTH = 560;
const EDITOR_RESERVE = 280;

export function projectSidebarBounds(shellWidth: number, navWidth: number, auxWidth: number) {
  const remaining = Math.max(0, Math.floor(shellWidth - navWidth - auxWidth));
  // If the viewport is already tight, split the remaining space rather than
  // letting the sidebar's desktop minimum consume the editor.
  const min = Math.min(MIN_PROJECT_WIDTH, Math.floor(remaining * 0.45));
  const max = Math.min(MAX_PROJECT_WIDTH, Math.max(min, remaining - EDITOR_RESERVE));
  return { min, max };
}

export function clampProjectWidth(width: number, bounds: { min: number; max: number }) {
  return Math.max(bounds.min, Math.min(Math.round(width), bounds.max));
}
