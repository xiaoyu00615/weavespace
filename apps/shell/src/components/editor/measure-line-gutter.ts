/** Copy the native textarea's typography and content-box geometry to a hidden mirror. */
const PROPERTIES = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant',
  'line-height', 'letter-spacing', 'word-spacing', 'tab-size', 'text-indent', 'text-transform',
  'text-align', 'direction', 'writing-mode', 'white-space', 'overflow-wrap', 'word-break',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
] as const;

export interface GutterMeasurement {
  readonly tops: readonly number[];
  readonly lineHeight: number;
}

export function measureLineGutter(
  area: HTMLTextAreaElement,
  mirror: HTMLDivElement,
): GutterMeasurement | null {
  if (!area.clientWidth || !area.clientHeight || !mirror.children.length) return null;

  const style = getComputedStyle(area);
  const lineHeight = Number.parseFloat(style.lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0 || style.writingMode !== 'horizontal-tb') {
    return null;
  }

  for (const name of PROPERTIES) {
    mirror.style.setProperty(name, style.getPropertyValue(name));
  }

  // clientWidth includes padding but excludes borders/scrollbar. Border-box makes the
  // mirror's content width identical to the textarea's content width.
  mirror.style.boxSizing = 'border-box';
  mirror.style.width = area.clientWidth + 'px';
  mirror.style.height = 'auto';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = style.overflowWrap === 'normal' ? 'break-word' : style.overflowWrap;
  mirror.style.wordBreak = style.wordBreak;

  const rect = mirror.getBoundingClientRect();
  const tops = Array.from(mirror.children, child => {
    return child.getBoundingClientRect().top - rect.top;
  });
  const height = rect.height;

  // Do not retain stale geometry if the browser cannot reproduce the textarea layout.
  if (!Number.isFinite(height) || Math.abs(Math.max(area.clientHeight, height) - area.scrollHeight) > 2) return null;
  if (tops.length !== mirror.children.length) return null;
  if (tops.some((top, index) => !Number.isFinite(top) || (index > 0 && top <= tops[index - 1]))) {
    return null;
  }

  return { tops, lineHeight };
}
