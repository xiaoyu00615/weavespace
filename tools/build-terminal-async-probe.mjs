import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  process.stderr.write('terminal async probe is Windows x64 only; no fallback\n');
  process.exit(2);
}

const root = path.dirname(fileURLToPath(import.meta.url));
const cwd = path.resolve(root, '../tests/spikes/terminal/native/windows');
const result = spawnSync('npx', ['--yes', 'node-gyp@13.1.0', 'rebuild'], {
  cwd,
  stdio: 'inherit',
  shell: true,
  env: process.env
});

if (result.error) {
  process.stderr.write(String(result.error) + '\n');
  process.exit(1);
}
process.exit(result.status ?? 1);
