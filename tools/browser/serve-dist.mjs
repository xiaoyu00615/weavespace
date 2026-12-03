/**
 * R3A / B7 生产构建验证用的本机静态服务：
 * 只服务 apps/shell/dist，并把 /api 原样代理到 127.0.0.1:5177。
 * 不参与生产代码，不绑定 0.0.0.0。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const ROOT = 'apps/shell/dist';
const PORT = 5180;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

createServer(async (req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/api/')) {
    // 与 Vite dev 的 /api 代理等价：页面仍是 http://127.0.0.1:5178 的同源身份，
    // 否则 Host 的来源白名单会把本预览端口判成跨站（403），与生产行为无关。
    const headers = { ...req.headers, host: '127.0.0.1:5177', origin: 'http://127.0.0.1:5178' };
    if (headers.referer) headers.referer = 'http://127.0.0.1:5178/';
    const upstream = await fetch(`http://127.0.0.1:5177${url}`, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : await new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
      }),
    });
    res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
    res.end(Buffer.from(await upstream.arrayBuffer()));
    return;
  }
  const rel = normalize(decodeURIComponent(url.split('?')[0])).replace(/^([/\\]|\.\.[/\\])+/, '');
  const path = join(ROOT, rel === '' || rel === '.' ? 'index.html' : rel);
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    const body = await readFile(join(ROOT, 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  }
}).listen(PORT, '127.0.0.1', () => process.stdout.write(`prod-preview ${PORT}\n`));
