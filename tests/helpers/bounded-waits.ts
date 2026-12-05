/** Test-only bounded fixture waits. No production imports or fake success. */
async function within<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
function describe(value: unknown): string {
  if (value instanceof Error) return value.message;
  try { return JSON.stringify(value) ?? String(value); }
  catch { return String(value); }
}
function finish<T>(label: string, errors: unknown[], value: T | undefined): T {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, label + ': ' + errors.map(describe).join(' | '));
  return value as T;
}

/**
 * Require the real signal, and require the operation to remain held until release.
 * If the operation settles first, report its result/error; never synthesize started.
 * Keep the original manual release point inside the scenario. On any exit, release
 * once and drain the owned operation and scenario with bounded deadlines.
 * A deadline is a test failure, not cancellation of an arbitrary Promise.
 */
export async function withHeldStart<T>(
  label: string, started: Promise<void>, operation: Promise<unknown>,
  release: () => void, run: (release: () => void) => Promise<T>, timeoutMs = 5000,
): Promise<T> {
  let released = false;
  let entered = false;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    release();
  };
  const observed = operation.then(
    value => ({ status: 'fulfilled' as const, value }),
    error => ({ status: 'rejected' as const, error }),
  );
  const premature = new Promise<never>((_, reject) => {
    void observed.then(outcome => {
      if (released) return;
      const phase = entered ? 'before release' : 'before started';
      if (outcome.status === 'rejected') {
        reject(new Error(label + ' rejected ' + phase + ': ' + describe(outcome.error), { cause: outcome.error }));
      } else {
        reject(new Error(label + ' settled ' + phase + ': ' + describe(outcome.value)));
      }
    });
  });
  const errors: unknown[] = [];
  let value: T | undefined;
  let body: Promise<T> | undefined;
  try {
    await within(Promise.race([started, premature]), timeoutMs, label + ' started timeout');
    entered = true;
    body = Promise.resolve().then(() => run(releaseOnce));
    value = await within(Promise.race([body, premature]), timeoutMs, label + ' scenario timeout');
  } catch (error) { errors.push(error); }
  try { releaseOnce(); } catch (error) { errors.push(error); }
  try {
    const [completion] = await within(Promise.all([
      observed, body?.then(() => undefined, () => undefined),
    ]), timeoutMs, label + ' drain timeout after release');
    if (completion.status === 'rejected' && errors.length === 0) errors.push(completion.error);
  } catch (error) { errors.push(error); }
  return finish(label, errors, value);
}

/** Preserve the original assertion failure, even when fixture cleanup fails.
 * Never remove roots if Host closure cannot be confirmed. */
export async function withFixtureCleanup<T>(
  label: string, host: { close(): Promise<void> }, roots: { cleanup(): Promise<void> },
  run: () => Promise<T>, timeoutMs = 5000,
): Promise<T> {
  const errors: unknown[] = [];
  let value: T | undefined;
  try { value = await run(); } catch (error) { errors.push(error); }
  let closed = false;
  try {
    await within(Promise.resolve().then(() => host.close()), timeoutMs, label + ' host close timeout; roots retained');
    closed = true;
  } catch (error) { errors.push(error); }
  if (closed) {
    try { await within(Promise.resolve().then(() => roots.cleanup()), timeoutMs, label + ' root cleanup timeout'); }
    catch (error) { errors.push(error); }
  }
  return finish(label, errors, value);
}
