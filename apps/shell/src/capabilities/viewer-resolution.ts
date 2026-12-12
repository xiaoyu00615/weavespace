/**
 * Resolve the exact extension handler first. A fallback is consulted only when
 * the exact lookup misses and its owner explicitly confirms it is available.
 * If fallback also misses, preserve the original exact-lookup diagnostic.
 */
export function resolveExactThenFallback<
  Primary extends { readonly ok: boolean },
  Alternative extends { readonly ok: boolean },
>(
  exact: () => Primary,
  fallback: () => Alternative,
  canFallback: () => boolean,
): Primary | Alternative {
  const primary = exact();
  if (primary.ok || !canFallback()) return primary;
  const alternative = fallback();
  return alternative.ok ? alternative : primary;
}

/** Preserve the manifest-based protection and include the actual fallback owner. */
export function hasDirtyViewerState(
  pluginId: string,
  tabs: readonly { readonly extension: string; readonly dirty: boolean }[],
  declaredExtensions: readonly string[],
  resolveViewer: (extension: string) => { ok: true; providerId: string } | { ok: false },
): boolean {
  return tabs.some((tab) => {
    if (!tab.dirty) return false;
    if (declaredExtensions.includes(tab.extension)) return true;
    const resolved = resolveViewer(tab.extension);
    return resolved.ok && resolved.providerId === pluginId;
  });
}
