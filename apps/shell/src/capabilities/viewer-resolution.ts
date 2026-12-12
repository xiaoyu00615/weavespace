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
