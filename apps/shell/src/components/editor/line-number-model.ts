export const MAX_GUTTER_LINES = 10_000;
export const MAX_GUTTER_UNITS = 1_000_000;

export interface LineNumberModel {
  readonly lines: readonly string[];
  readonly digits: number;
  readonly available: boolean;
}

/** Visual-only model. Never use its normalized lines as an edit or save payload. */
export function buildLineNumberModel(value: string): LineNumberModel {
  if (value.length > MAX_GUTTER_UNITS) {
    return { lines: [], digits: 1, available: false };
  }
  const lines = value.split(/\r\n|\r|\n/);
  if (lines.length > MAX_GUTTER_LINES) {
    return { lines: [], digits: 1, available: false };
  }
  return { lines, digits: String(lines.length).length, available: true };
}

/** selectionStart uses UTF-16 offsets, matching String.slice and textarea semantics. */
export function logicalLineAt(value: string, offset: number): number {
  const end = Math.max(0, Math.min(value.length, Math.trunc(offset) || 0));
  return value.slice(0, end).split(/\r\n|\r|\n/).length;
}
