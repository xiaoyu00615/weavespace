/**
 * DEV-CI-02C RED baseline: this adapter intentionally reproduces the original
 * bare await started; the regression suite must fail before implementation.
 * Test-only. No production imports.
 */
export async function withHeldStart<T>(
  _label: string, started: Promise<void>, _operation: Promise<unknown>,
  release: () => void, run: (release: () => void) => Promise<T>, _timeoutMs = 5000,
): Promise<T> {
  await started;
  return run(release);
}
