// DEV-CI-01A: read-only production root checks on owned temporary fixtures.
import { mkdtempSync, mkdirSync, realpathSync, statSync, lstatSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir, release, platform } from 'node:os';
import { join, resolve, parse } from 'node:path';
import { execFileSync } from 'node:child_process';
import { inspectProjectRoot } from '../../packages/project-registry/root-status.ts';
import { isUntrustedResolution, rootTokenOf } from '../../packages/storage/path-safety.ts';

function safe(fn) {
  try { return { ok: true, value: fn() }; }
  catch (e) { return { ok: false, code: e?.code ?? e?.errorCode ?? null, message: String(e?.message ?? e) }; }
}
function emit(event, data) {
  console.log(JSON.stringify({ event, ...data }, (_, v) => typeof v === 'bigint' ? v.toString() : v));
}
const volumeCache = new Map();
function volume(path) {
  const drive = parse(resolve(path)).root.match(/^([A-Za-z]):/);
  if (platform() !== 'win32' || !drive) return { status: 'NOT_WINDOWS_DRIVE' };
  const id = drive[1].toUpperCase() + ':';
  if (volumeCache.has(id)) return volumeCache.get(id);
  let result;
  // PowerShell startup can be slow on a cold Windows runner. Retry only the
  // transient spawn timeout; the NTFS assertion itself remains unchanged.
  for (let attempt = 0; attempt < 2; attempt++) {
    result = safe(() => JSON.parse(execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='" + id + "'\" | Select-Object DeviceID,FileSystem,DriveType | ConvertTo-Json -Compress"
    ], { encoding: 'utf8', timeout: 30000 }).trim()));
    if (result.ok || result.code !== 'ETIMEDOUT') break;
  }
  volumeCache.set(id, result);
  return result;
}
function facts(path) {
  const big = safe(() => {
    const s = statSync(path, { bigint: true });
    return { dev: s.dev, ino: s.ino, birthtimeNs: s.birthtimeNs, directory: s.isDirectory() };
  });
  return {
    path, literal: resolve(path), realpath: safe(() => realpathSync(path)),
    native: safe(() => realpathSync.native(path)),
    volume: volume(path),
    link: safe(() => lstatSync(path).isSymbolicLink()),
    stat: big, untrusted: safe(() => isUntrustedResolution(path)),
    rootToken: safe(() => rootTokenOf(path)),
    inspection: inspectProjectRoot(path),
  };
}
emit('environment', { node: process.version, platform: platform(), release: release(), cwd: process.cwd(), tmpdir: tmpdir(), runnerTemp: process.env.RUNNER_TEMP ?? null, sha: process.env.GITHUB_SHA ?? null });
const parents = [['default-temp', tmpdir()], ['checkout', process.cwd()]];
if (process.env.RUNNER_TEMP) parents.push(['runner-temp', process.env.RUNNER_TEMP]);
let failures = 0;
let notObserved = 0;
for (const [label, parent] of parents) {
  let owned;
  try {
    owned = mkdtempSync(join(parent, 'ws-dev-ci-01a-'));
    const normal = join(owned, 'project-a');
    mkdirSync(normal);
    const ordinary = facts(normal);
    emit('ordinary', { label, ...ordinary });
    if (ordinary.inspection.status !== 'READY') failures++;
    if (platform() === 'win32' && (!ordinary.volume.ok || ordinary.volume.value?.FileSystem !== 'NTFS')) failures++;
    const canonical = safe(() => realpathSync.native(normal));
    if (canonical.ok) emit('canonical-counterpart', { label, ...facts(canonical.value) });
    const negative = join(owned, 'link');
    const link = safe(() => symlinkSync(normal, negative, platform() === 'win32' ? 'junction' : 'dir'));
    if (!link.ok) {
      notObserved++;
      emit('link-control', { label, status: 'NOT_OBSERVED', error: link });
    } else {
      const observed = facts(negative);
      emit('link-control', { label, status: observed.inspection.status === 'UNAVAILABLE' ? 'REJECTED' : 'UNEXPECTED_READY', ...observed });
      if (observed.inspection.status !== 'UNAVAILABLE') failures++;
      // Remove the link itself before recursively cleaning the owned directory.
      rmSync(negative, { force: true });
    }
  } catch (e) {
    failures++;
    emit('probe-error', { label, message: String(e?.stack ?? e) });
  } finally {
    if (owned) {
      const cleanup = safe(() => rmSync(owned, { recursive: true, force: true }));
      if (!cleanup.ok) { failures++; emit('cleanup-error', { label, cleanup }); }
    }
  }
}
emit('summary', { failures, notObserved, status: failures ? 'OBSERVED_FAILURE' : notObserved ? 'INCOMPLETE' : 'CONTROLS_PASS' });
process.exitCode = failures || notObserved ? 1 : 0;
