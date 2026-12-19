import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

// First-party terminal launcher: Windows x64 only. Build failure or another
// platform exits non-zero; there is no alternative launcher fallback.
if (process.platform !== 'win32' || process.arch !== 'x64') {
  process.stderr.write('Terminal native launcher is Windows x64-only; refusing to build.\n');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const cwd = join(here, '../plugins/terminal/native/windows');
const result = spawnSync('npx', ['--yes', 'node-gyp@13.1.0', 'rebuild'], {cwd, stdio: 'inherit', shell: true});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
