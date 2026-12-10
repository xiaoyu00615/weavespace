/** Shared grid budget. Preferences are not overwritten by viewport clamping. */
export const DEFAULT_SIDE_WIDTH = 300;
const RAIL = 36;
const EDITOR = 280;
export interface SideDockGeometryInput {
  shellWidth: number; navWidth: number; leftPreferred: number; rightPreferred: number;
  leftCollapsed: boolean; rightCollapsed: boolean; projectVisible: boolean;
  priority?: 'left' | 'right';
}
const integer = (n: number) => Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(integer(n), max));

export function computeSideDockGeometry(input: SideDockGeometryInput) {
  const width = integer(input.shellWidth);
  const nav = Math.min(integer(input.navWidth), Math.max(0, width - 1));
  const available = width - nav;
  if (!input.projectVisible) return {nav, left:0, editor:available, right:0, leftMin:0, leftMax:0, rightMin:0, rightMax:0};
  // On truly tiny viewports give the editor a positive share; at normal widths reserve 280.
  const reserve = Math.min(EDITOR, Math.max(available > 0 ? 1 : 0, Math.floor(available * 0.7)));
  const budget = available - reserve;
  const leftNominal = input.leftCollapsed ? RAIL : 180;
  const rightNominal = input.rightCollapsed ? RAIL : 160;
  const minSum = leftNominal + rightNominal;
  const leftMin = Math.min(leftNominal, Math.floor(budget * leftNominal / minSum));
  const rightMin = Math.min(rightNominal, Math.max(0, budget - leftMin));
  const leftMax = input.leftCollapsed ? leftMin : Math.min(560, budget - rightMin);
  const rightMax = input.rightCollapsed ? rightMin : Math.min(720, budget - leftMin);
  let left = leftMin, right = rightMin;
  if (input.priority === 'right') {
    right = clamp(input.rightPreferred, rightMin, rightMax);
    left = clamp(input.leftPreferred, leftMin, Math.min(leftMax, budget - right));
  } else {
    left = clamp(input.leftPreferred, leftMin, leftMax);
    right = clamp(input.rightPreferred, rightMin, Math.min(rightMax, budget - left));
  }
  return {nav, left, editor:available-left-right, right, leftMin, leftMax, rightMin, rightMax};
}
