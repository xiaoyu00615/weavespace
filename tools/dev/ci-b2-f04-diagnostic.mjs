// DEV-CI-01B: independent diagnostic of original B2-F04, not a replacement test.
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost } from '../../tests/helpers/s11c-harness.ts';
import { inspectProjectRoot } from '../../packages/project-registry/root-status.ts';
import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const PRIMARY = 'legacy-group:primary';
const SECONDARY = 'legacy-group:secondary';
let roots, host, release, pending, stage = 'initial';
let failed = false;
const log = (event, data = {}) => console.log(JSON.stringify({ event, stage, ...data }, (_, v) => typeof v === 'bigint' ? v.toString() : v));
const watchdog = setTimeout(() => { log('hard-timeout'); process.exit(2); }, 60000);
function bounded(p, ms = 10000) {
  const controller = new AbortController();
  return Promise.race([
    p,
    delay(ms, undefined, { signal: controller.signal }).then(() => { throw new Error('stage timeout: ' + stage); }),
  ]).finally(() => controller.abort());
}
function rootFacts(path) {
  try {
    const s = statSync(path, { bigint: true });
    return { path, native: realpathSync.native(path), dev: s.dev, ino: s.ino, birthtimeNs: s.birthtimeNs, inspection: inspectProjectRoot(path) };
  } catch (e) { return { path, inspection: inspectProjectRoot(path), error: String(e) }; }
}
try {
  stage = 'makeRoots'; roots = await bounded(makeRoots('ws-b2-f04-'));
  log('roots', { tmpdir: tmpdir(), a: rootFacts(roots.rootA), b: rootFacts(roots.rootB), c: inspectProjectRoot(roots.rootC) });
  stage = 'startHost'; host = await bounded(startHost(roots, 'multi'));
  const h = makeHarness(host.url, new MemoryStorage());
  stage = 'bootLive'; await bounded(h.bootLive());
  log('loaded-projects', { projects: h.state.projects, mode: h.mode() });
  stage = 'first-open'; const first = await bounded(h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a'));
  log('first-open-result', { outcome: first, openCalls: h.callCount('openDocument') });
  // Continue original prelude even if first open rejects: original B2-F04 does not check its result.
  stage = 'split-and-focus';
  h.dispatch({ type: 'SET_LAYOUT', layout: 'vertical' });
  h.dispatch({ type: 'FOCUS_GROUP', groupId: SECONDARY });
  h.dispatch({ type: 'SET_PANE_TAB', pane: 'secondary', docId: 'doc:project-a/a.md' });
  log('focus', { focusedGroupId: h.state.focusedGroupId });
  if (h.state.focusedGroupId !== SECONDARY) throw new Error('original focus precondition failed');
  stage = 'await-started-or-early-settle';
  const before = h.callCount('openDocument');
  release = h.holdNextOpen();
  const started = h.nextOpenStarted();
  pending = h.opener.openNode(nodeOf('docs/notes.md', 'project-a'), 'project-a');
  const settled = pending.then(outcome => ({ kind: 'settled-before-started', outcome }), e => ({ kind: 'rejected-before-started', error: String(e) }));
  const observed = await bounded(Promise.race([started.then(() => ({ kind: 'started' })), settled]));
  log('race-result', { ...observed, before, after: h.callCount('openDocument') });
  if (observed.kind !== 'started') {
    failed = true;
    log('early-settlement', { first, observed });
  } else {
    stage = 'release-and-settle';
    h.dispatch({ type: 'FOCUS_GROUP', groupId: PRIMARY });
    release(); release = undefined;
    const outcome = await bounded(pending);
    log('opened-after-release', { outcome, focusedGroupId: h.state.focusedGroupId });
    if (!first.ok || !outcome.ok) failed = true;
  }
} catch (e) {
  failed = true;
  log('diagnostic-error', { error: String(e?.stack ?? e) });
} finally {
  stage = 'cleanup';
  try { release?.(); } catch (e) { failed = true; log('release-error', { error: String(e) }); }
  if (pending) try { await bounded(pending, 5000); } catch (e) { failed = true; log('pending-cleanup-error', { error: String(e) }); }
  if (host) try { await bounded(host.close(), 5000); } catch (e) { failed = true; log('host-cleanup-error', { error: String(e) }); }
  if (roots) try { await bounded(roots.cleanup(), 5000); } catch (e) { failed = true; log('root-cleanup-error', { error: String(e) }); }
  clearTimeout(watchdog);
}
log('summary', { status: failed ? 'OBSERVED_FAILURE' : 'DIAGNOSTIC_COMPLETED', sha: process.env.GITHUB_SHA ?? null });
process.exitCode = failed ? 1 : 0;
