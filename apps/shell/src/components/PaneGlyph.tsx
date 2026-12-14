const PANE_GLYPHS = {
  right: 'M2.5 4h11v8h-11zM9.5 4v8',
  down: 'M2.5 4h11v8h-11zM2.5 9h11',
  more: 'M4 8h.15m3.8 0h.15m3.8 0h.15',
  collapse: 'M2.5 4h11v8h-11zM5.5 8h5',
  maximize:'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  restore:'M6 2.5V6H2.5M10 2.5V6h3.5M10 13.5V10h3.5M6 13.5V10H2.5',
  empty: 'M5 2.5h4l3 3V13.5H4V2.5h1zM9 2.5v3h3M6.5 8.5h3M6.5 10.5h3',
} as const;

export function PaneGlyph({ kind }: { kind: keyof typeof PANE_GLYPHS }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d={PANE_GLYPHS[kind]} fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

