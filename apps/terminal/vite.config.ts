import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLoopbackOrigin, terminalSecurityHeaders } from '../../packages/contracts/terminal-origin.ts';

const appDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(appDir, '../..');
const apiTarget = process.env.WS_API_TARGET ?? 'http://127.0.0.1:5177';

function terminalPort(): number {
  const raw = process.env.WS_TERMINAL_PORT;
  if (raw === undefined || raw === '') return 5196;
  if (!/^[1-9][0-9]{3,4}$/.test(raw)) throw Error('Invalid WS_TERMINAL_PORT');
  const port = Number(raw);
  if (port < 1024 || port > 65535) throw Error('Invalid WS_TERMINAL_PORT');
  return port;
}

function requiredShellOrigin(): string {
  const shell = parseLoopbackOrigin(process.env.WS_SHELL_ORIGIN);
  if (!shell) throw Error('Invalid or missing WS_SHELL_ORIGIN for terminal server');
  return shell.origin;
}

export default defineConfig(({ command }) => {
  const serving = command === 'serve';
  const headers = serving ? terminalSecurityHeaders(requiredShellOrigin()) : undefined;
  const port = terminalPort();
  const proxy = { '/api': { target: apiTarget, changeOrigin: false } };
  return {
    appType: 'spa' as const,
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      hmr: false,
      headers,
      proxy,
      fs: { strict: true, allow: [repoRoot] }
    },
    preview: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      headers,
      proxy
    },
    build: { outDir: 'dist', sourcemap: false }
  };
});
