/** Developer-only foreground launcher. Does not install, update, or release. */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDevArgs, childEnv } from './v01-config.mjs';
import {ensureStoreKind,STORE_KIND_FILE} from '../release/manager.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const shellDir = join(root, 'apps/shell');
const vite = join(shellDir, 'node_modules/vite/bin/vite.js');
const hostEntry = join(root, 'apps/server/src/main.ts');
const ipcEntry = join(root, 'tools/release/host-entry.mjs');
const delay = ms => new Promise(r => setTimeout(r, ms));
const url = port => 'http://127.0.0.1:' + port;
function portFree(port) {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', () => fail(Error('Port ' + port + ' unavailable; no existing process will be stopped')));
    s.listen({ host: '127.0.0.1', port, exclusive: true }, () => s.close(e => e ? fail(e) : ok()));
  });
}
function child(args, cwd, env, ipc = false) {
  const p = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'inherit', 'inherit', ...(ipc ? ['ipc'] : [])], windowsHide: false });
  const state = { p, closed: false, code: null, ready: false };
  state.done = new Promise(ok => {
    p.once('error', e => console.error('Child start failed: ' + e.code));
    p.once('close', code => { state.code = code; state.closed = true; ok(); });
  });
  if (ipc) p.on('message', m => { if (m === 'ws-release:ready') state.ready = true; });
  return state;
}
/** Diagnose a deadline breach without pretending that the owned process exited.
 * Keep the foreground launcher and IPC alive until the actual close event.
 */
export async function waitForOwnedExit(label, state, timeoutMs=10000, report=console.error) {
  let timely=true;
  const timer=state.closed?undefined:setTimeout(()=>{
    timely=false;
    report(label+' shutdown not confirmed after '+timeoutMs+' ms | PID='+state.p.pid+
      ' | still waiting for actual exit; inspect owned process logs, do not delete workspace.lock.');
  },timeoutMs);
  try {
    await state.done;
    report(label+' shutdown confirmed | PID='+state.p.pid+' | exit='+String(state.code));
    return timely;
  }finally{if(timer!==undefined)clearTimeout(timer);}
}
async function health(port) {
  try {
    const r = await fetch(url(port) + '/api/health', { signal: AbortSignal.timeout(1000), redirect: 'error' });
    if (!r.ok) return null;
    const h = await r.json();
    return h.status === 'APPLIED' && h.mode === 'live' && h.workspaceMode === 'multi' ? h : null;
  } catch { return null; }
}
function readAiConfig(path) {
  if (!path) return undefined;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error('Invalid local AI config file');
  const raw = readFileSync(path, 'utf8');
  try { JSON.parse(raw); } catch { throw Error('Invalid local AI configuration JSON'); } // Never include input in diagnostics.
  return raw;
}
function requireFile(path, hint) {
  if (!existsSync(path)) throw Error(hint);
}
async function doctor(c) {
  const h = await health(c.hostPort), s = await health(c.shellPort);
  console.log(JSON.stringify({ node: process.version, repository: root, store: c.store,
    storeExists: existsSync(c.store), storeKindMarkerPresent:existsSync(join(c.store,STORE_KIND_FILE)), hostPort: c.hostPort, shellPort: c.shellPort,
    hostEntryExists: existsSync(hostEntry), viteInstalled: existsSync(vite),
    previewBuilt: existsSync(join(shellDir, 'dist/index.html')),
    hostManagedHealth: !!h, shellManagedHealth: !!s,
    proxyIdentityMatches: !!h && !!s && h.workspaceKey === s.workspaceKey,
    aiConfigSpecified: !!c.aiConfig, aiConfigExists: !!c.aiConfig && existsSync(c.aiConfig)
  }, null, 2));
  // Diagnostic observations only; no secrets, no claim of ownership, no repair.
}
export async function run(c) {
  if (c.mode === 'doctor') return doctor(c);
  if(c.mode==='store-init'){
    if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Store classification requires your local interactive terminal');
    const {createInterface:prompt}=await import('node:readline/promises');
    console.log('Development Store: '+c.store+' | Existing project and workspace bytes will not be migrated.');
    const rl=prompt({input:process.stdin,output:process.stdout});
    try{if(await rl.question('Type APPROVE DEVELOPMENT to classify this directory: ')!=='APPROVE DEVELOPMENT')return;
      ensureStoreKind(c.store,'development',{adoptLegacy:true,create:true});
      console.log('Development Store kind confirmed.');
    }finally{rl.close();}return;
  }
  if (c.mode === 'ai-init') {
    ensureStoreKind(c.store,'development');
    const {initializeDevAi}=await import('./v01-ai-bootstrap.mjs');
    return initializeDevAi(root,c.store);
  }
  const withHost = c.mode === 'all' || c.mode === 'host';
  const withShell = c.mode !== 'host';
  if (withHost) { requireFile(hostEntry, 'Host source missing'); requireFile(ipcEntry, 'Host shutdown adapter missing'); }
  if (withShell) requireFile(vite, 'Shell dependencies missing: npm ci --prefix apps/shell');
  if (c.mode === 'preview') requireFile(join(shellDir, 'dist/index.html'), 'Build first: npm run build:shell');
  let aiRaw = withHost ? readAiConfig(c.aiConfig) : undefined;
  if(c.bootstrap){
    ensureStoreKind(c.store,'development');
    const {createBootstrapStore,loadBootstrapVault}=await import('./v01-ai-bootstrap.mjs');
    aiRaw=createBootstrapStore(c.store,loadBootstrapVault(root)).load();
  }
  let host, shell, reader, requested = false, sent = false, ready = false;
  function stop() {
    requested = true;
    if (host && !host.closed && host.p.connected && !sent) {
      sent = true;
      host.p.send('ws-release:shutdown', e => {
        if (e) console.error('Host shutdown not confirmed; do not delete its workspace lock.');
      });
    }
    if (shell && !shell.closed) shell.p.kill();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (withHost) await portFree(c.hostPort);
    if (withShell) await portFree(c.shellPort);
    if (requested) return;
    reader = createInterface({ input: process.stdin, terminal: false });
    reader.on('line', line => { if (line.trim().toLowerCase() === 'q') stop(); });
    console.log('DEV ONLY | store=' + c.store + ' | Host=' + c.hostPort + ' | Shell=' + c.shellPort);
    console.log('Host API: ' + url(c.hostPort) + '/');
    console.log('Shell URL: ' + url(c.shellPort) + '/'+ (withShell?' (this launcher)':' (start separately; not verified by Host-only mode)'));
    console.log('Save documents first; then enter q + Enter or Ctrl+C to stop owned processes.');
    if (withHost) {
      ensureStoreKind(c.store,'development',{create:true});
      host = child(['--experimental-strip-types', ipcEntry, hostEntry, '--workspace-store', c.store, String(c.hostPort)], root, childEnv(process.env, c.hostPort, aiRaw), true);
      console.log('Host PID: ' + host.p.pid);
    }
    let h = null;
    const deadline = Date.now() + 30000;
    while (!requested && !host?.closed && Date.now() < deadline) {
      if (!withHost || host.ready) h = await health(c.hostPort);
      if (h) break;
      await delay(150);
    }
    if (requested) return;
    if (!h || host?.closed) throw Error('Managed Host not ready on ' + url(c.hostPort));
    if (withShell) {
      shell = child([vite, ...(c.mode === 'preview' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(c.shellPort), '--strictPort'], shellDir, childEnv(process.env, c.hostPort));
      console.log('Shell PID: ' + shell.p.pid);
      const deadline = Date.now() + 30000;
      while (!requested && !shell.closed && !host?.closed && Date.now() < deadline) {
        const [direct, proxied, ui] = await Promise.all([
          health(c.hostPort), health(c.shellPort),
          fetch(url(c.shellPort) + '/', { signal: AbortSignal.timeout(1000), redirect: 'error' }).then(r => r.ok).catch(() => false)
        ]);
        if (direct && proxied && direct.workspaceKey === proxied.workspaceKey && ui) { ready = true; break; }
        await delay(150);
      }
    } else ready = true;
    if (requested) return;
    if (!ready || shell?.closed || host?.closed) throw Error('Shell/Host readiness not confirmed');
    if(aiRaw!==undefined){
      let available=false;
      try{
        const r=await fetch(url(c.hostPort)+'/api/extensions/ai/availability',{signal:AbortSignal.timeout(2000),redirect:'error'});
        available=r.ok&&(await r.json()).available===true;
      }catch{/* core health is independent of AI */}
      if(!available)console.error('AI NOT READY: core workbench is available; check native modules and approved configuration.');
      else console.log('AI HOST READY: connection and credentials still require user verification.');
    }
    if(withHost && aiRaw===undefined && !c.bootstrap) {
      console.log('AI HOST DISABLED: this launch starts the core workbench only. If AI was explicitly initialized, restart with npm run dev:ai using the same store.');
    }
    console.log('DEV READY: ' + url(withShell ? c.shellPort : c.hostPort) + '/');
    await Promise.race([host?.done, shell?.done].filter(Boolean));
    if (!requested) { console.error('Owned process stopped unexpectedly'); process.exitCode = 1; }
  } finally {
    stop();
    // Host closes through production IPC, never taskkill/force or lock deletion.
    const shutdownResults=await Promise.all([
      ...(host?[waitForOwnedExit('Host',host)]:[]),
      ...(shell?[waitForOwnedExit('Shell',shell)]:[]),
    ]);
    if(shutdownResults.some(result=>!result))process.exitCode=1;
    if (host && host.code !== 0) process.exitCode = 1;
    reader?.close();
    if (reader) process.stdin.pause();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await run(parseDevArgs(process.argv.slice(2), root)); }
  catch (e) { console.error('DEV ERROR: ' + e.message); process.exitCode = 1; }
}
