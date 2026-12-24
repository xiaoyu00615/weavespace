// G-TERM 方案 A（Dock 内嵌、独立 loopback origin、第一方可信父页面）的惰性负对照夹具：
// 仅合成端口与字节计数，不启动 shell、不读取项目文件、不提供任何生产端点。
// 这里刻意实现"最小正确策略"以便负对照能失败：终端页面只允许被精确 Shell origin
// frame；终端凭据只存活在终端帧自己的同源闭包里；Shell 侧没有任何终端凭据；终端
// 脚本不注册任何 message/postMessage 写入桥；终端 API 只认精确 Origin + same-origin。
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';

const secret = () => randomBytes(32).toString('hex');

function send(res, status, body, type = 'application/json', extra = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    ...extra
  });
  res.end(body);
}

const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port));
});
const closeServer = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

const TERMINAL_CLIENT = [
  '(function(){',
  '  let ready = false, written = false, error = null;',
  '  async function start(){',
  '    try{',
  '      var boot = await fetch("/bootstrap");',
  '      if(boot.status !== 200) throw Error("bootstrap " + boot.status);',
  '      var token = (await boot.json()).token;',
  '      var created = await fetch("/create", {method:"POST", headers:{"Content-Type":"application/json","x-surface-token":token},',
  '        body: JSON.stringify({project:"fixture-project"})});',
  '      if(created.status !== 200) throw Error("create " + created.status);',
  '      var capability = (await created.json()).capability;',
  '      var result = await fetch("/write", {method:"POST", headers:{"Content-Type":"application/json","x-surface-token":token},',
  '        body: JSON.stringify({project:"fixture-project", capability:capability, bytes:"terminal-byte"})});',
  '      written = result.status === 200;',
  '    }catch(e){ error = String((e && e.message) || e); }',
  '    ready = true;',
  '    Object.defineProperty(window, "__surfaceA", {value: Object.freeze({ready:true, written:written, error:error}), configurable:false});',
  '  }',
  '  start();',
  '})();'
].join('\n');

const SHELL_CLIENT = [
  '(function(){',
  '  window.__shell = Object.freeze({',
  '    ready: true,',
  '    frame: (id, url) => new Promise(resolve => {',
  '      var old = document.getElementById(id); if(old) old.remove();',
  '      var f = document.createElement("iframe"); f.id = id; f.src = url;',
  '      f.onload = () => resolve("load"); f.onerror = () => resolve("error");',
  '      document.body.append(f);',
  '    }),',
  '    inspect: id => {',
  '      var f = document.getElementById(id); var href = null, error = null;',
  '      try{ href = f.contentWindow.location.href; }catch(e){ error = e.name; }',
  '      return {contentDocumentNull: f.contentDocument === null, href: href, error: error};',
  '    },',
  '    post: (id, data) => { var f = document.getElementById(id); if(!f) return false; f.contentWindow.postMessage(data, "*"); return true; }',
  '  });',
  '})();'
].join('\n');

const EVIL_CLIENT = [
  '(function(){',
  '  window.__evil = Object.freeze({',
  '    ready: true,',
  '    frame: (id, url) => new Promise(resolve => {',
  '      var old = document.getElementById(id); if(old) old.remove();',
  '      var f = document.createElement("iframe"); f.id = id; f.src = url;',
  '      f.onload = () => resolve("load"); f.onerror = () => resolve("error");',
  '      document.body.append(f);',
  '    })',
  '  });',
  '})();'
].join('\n');

/**
 * @returns {Promise<{terminalOrigin:string,shellOrigin:string,evilOrigin:string,
 *   terminalToken:string,approve:(project:string,ttlMs?:number)=>void,
 *   created:number,writes:number,issuedCapability:()=>string|null,
 *   events:Array<object>,close:()=>Promise<void>}>}
 */
export async function createSurfaceAFixture() {
  const terminalToken = secret();
  let capability = null;
  let shellOrigin = '', terminalOrigin = '', evilOrigin = '';
  let approval = null, created = 0, writes = 0;
  const events = [];

  const record = (server, req, accepted) => {
    events.push({
      server,
      method: req.method,
      path: req.url,
      origin: req.headers.origin ?? null,
      site: req.headers['sec-fetch-site'] ?? null,
      dest: req.headers['sec-fetch-dest'] ?? null,
      accepted
    });
  };

  const terminalSecurityHeaders = () => ({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors " + shellOrigin +
      "; base-uri 'none'; form-action 'none'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer'
  });

  const shellSecurityHeaders = () => ({
    // The fixture's Shell deliberately allows connect-src to the terminal origin so
    // cross-origin attacks actually reach the terminal server and are rejected there;
    // the negative control must not rely only on the Shell's own CSP.
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self' " + terminalOrigin +
      "; frame-src " + terminalOrigin +
      "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer'
  });

  const terminalServer = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(terminalOrigin).host) {
        record('terminal', req, false);
        return send(res, 403, '{}');
      }
      const path = req.url ?? '/';
      if (req.method === 'GET' && (path === '/' || path === '/evil-probe')) {
        const probe = path === '/evil-probe';
        record('terminal', req, true);
        const script = '/terminal-client.js' + (probe ? '?evil-probe=1' : '');
        return send(res, 200,
          '<!doctype html><title>Surface A terminal fixture</title><main id="terminal">terminal</main><script src="' + script + '"></script>',
          'text/html', terminalSecurityHeaders());
      }
      if (req.method === 'GET' && path.startsWith('/terminal-client.js')) {
        if (req.headers['sec-fetch-site'] !== 'same-origin') {
          record('terminal', req, false);
          return send(res, 403, '{}');
        }
        record('terminal', req, true);
        return send(res, 200, TERMINAL_CLIENT, 'application/javascript', terminalSecurityHeaders());
      }
      if (req.method === 'GET' && path === '/bootstrap') {
        if (req.headers['sec-fetch-site'] !== 'same-origin') {
          record('terminal', req, false);
          return send(res, 403, '{}');
        }
        record('terminal', req, true);
        return send(res, 200, JSON.stringify({token: terminalToken}));
      }
      const deny = () => {
        record('terminal', req, false);
        return send(res, 403, '{}');
      };
      if (req.method !== 'POST' || req.headers.origin !== terminalOrigin ||
          req.headers['sec-fetch-site'] !== 'same-origin' ||
          req.headers['x-surface-token'] !== terminalToken ||
          req.headers['content-type'] !== 'application/json') return deny();
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2048) return deny();
      }
      let data;
      try { data = JSON.parse(raw); } catch { return deny(); }
      if (path === '/create') {
        if (created !== 0 || !approval || approval.project !== data.project ||
            approval.expires < Date.now() || data.project !== 'fixture-project') return deny();
        approval = null;
        created++;
        capability = secret();
        record('terminal', req, true);
        return send(res, 200, JSON.stringify({capability}));
      }
      if (path === '/write' && created === 1 && capability && data.project === 'fixture-project' &&
          data.capability === capability && data.bytes === 'terminal-byte') {
        writes++;
        record('terminal', req, true);
        return send(res, 200, JSON.stringify({writes}));
      }
      return deny();
    } catch {
      return send(res, 400, '{}');
    }
  });

  const shellServer = createServer((req, res) => {
    if (req.headers.host !== new URL(shellOrigin).host) {
      record('shell', req, false);
      return send(res, 403, '{}');
    }
    const path = req.url ?? '/';
    if (req.method === 'GET' && path === '/') {
      record('shell', req, true);
      return send(res, 200,
        '<!doctype html><title>Surface A trusted Shell fixture</title><main id="shell">shell</main><script src="/shell-client.js"></script>',
        'text/html', shellSecurityHeaders());
    }
    if (req.method === 'GET' && path === '/shell-client.js') {
      record('shell', req, true);
      return send(res, 200, SHELL_CLIENT, 'application/javascript', shellSecurityHeaders());
    }
    record('shell', req, false);
    return send(res, 403, '{}');
  });

  const evilServer = createServer((req, res) => {
    if (req.headers.host !== new URL(evilOrigin).host) {
      record('evil', req, false);
      return send(res, 403, '{}');
    }
    const path = req.url ?? '/';
    if (req.method === 'GET' && path === '/') {
      record('evil', req, true);
      return send(res, 200,
        '<!doctype html><title>Untrusted embedding fixture</title><main id="evil">evil</main><script src="/evil.js"></script>',
        'text/html');
    }
    if (req.method === 'GET' && path === '/evil.js') {
      record('evil', req, true);
      return send(res, 200, EVIL_CLIENT, 'application/javascript');
    }
    record('evil', req, false);
    return send(res, 403, '{}');
  });

  try {
    shellOrigin = await listen(shellServer);
    evilOrigin = await listen(evilServer);
    terminalOrigin = await listen(terminalServer);
  } catch (error) {
    await Promise.allSettled([closeServer(shellServer), closeServer(evilServer), closeServer(terminalServer)]);
    throw error;
  }

  return {
    terminalOrigin,
    shellOrigin,
    evilOrigin,
    terminalToken,
    approve(project, ttlMs = 60000) {
      approval = {project, expires: Date.now() + ttlMs};
    },
    get created() { return created; },
    get writes() { return writes; },
    issuedCapability: () => capability,
    events,
    async close() {
      await Promise.all([closeServer(terminalServer), closeServer(shellServer), closeServer(evilServer)]);
    }
  };
}
