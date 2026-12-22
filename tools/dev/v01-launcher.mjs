/** Developer-only foreground launcher. Does not install, update, or release. */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {attachAiModeTerminal} from './ai-mode-terminal.mjs';
import { parseDevArgs, childEnv } from './v01-config.mjs';
import {ensureStoreKind,STORE_KIND_FILE} from '../release/manager.mjs';
import {probeDevEndpoint,diagnoseDevEndpoints,proxyStatus,publicProbe} from './v01-diagnostics.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const shellDir = join(root, 'apps/shell');
const terminalDir = join(root, 'apps/terminal');
const vite = join(shellDir, 'node_modules/vite/bin/vite.js');
const terminalVite = join(terminalDir, 'node_modules/vite/bin/vite.js');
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
  const d=await diagnoseDevEndpoints(c.hostPort,c.shellPort);
  console.log(JSON.stringify({ node: process.version, repository: root, store: c.store,
    storeExists: existsSync(c.store), storeKindMarkerPresent:existsSync(join(c.store,STORE_KIND_FILE)), hostPort: c.hostPort, shellPort: c.shellPort,
    terminalEnabled: c.terminalEnabled, terminalPort: c.terminalPort, terminalOrigin: 'http://127.0.0.1:' + c.terminalPort,
    terminalUiBuilt: existsSync(join(terminalDir, 'dist/index.html')),
    hostEntryExists: existsSync(hostEntry), viteInstalled: existsSync(vite),
    previewBuilt: existsSync(join(shellDir, 'dist/index.html')),
    hostManagedHealth:d.host.state==='ready', shellManagedHealth:d.proxy.state==='ready',
    proxyIdentityMatches:d.proxyStatus==='workspace-match',
    checks:{host:publicProbe(d.host),proxy:publicProbe(d.proxy),shell:publicProbe(d.ui),ai:publicProbe(d.ai)},
    proxyStatus:d.proxyStatus,
    workspaceLockPresent:existsSync(join(c.store,'workspace.lock')),
    diagnosticNativeFilePresent: existsSync(join(root,'packages/observability/native/windows/build/Release/diagnostic_history_native.node')),
    diagnosticHistory:d.host.diagnosticHistory??'unconfirmed',
    aiConfigSpecified: !!c.aiConfig, aiConfigExists: !!c.aiConfig && existsSync(c.aiConfig)
  }, null, 2));
  // Diagnostic observations only; no secrets, no claim of ownership, no repair.
}
export async function run(c) {
  if (c.mode === 'doctor') return doctor(c);
  if(c.mode==='ai-doctor'){
    if(c.aiConfig)throw Error('AI doctor inspects the dev:ai bootstrap store, not an explicit config file');
    const {inspectDevAi}=await import('./v012-ai-doctor.mjs');
    console.log(JSON.stringify(inspectDevAi(root,c.store),null,2));return;
  }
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
  const withTerminal = c.terminalEnabled === true;
  if (withHost) { requireFile(hostEntry, 'Host source missing'); requireFile(ipcEntry, 'Host shutdown adapter missing'); }
  if (withShell) requireFile(vite, 'Shell dependencies missing: npm ci --prefix apps/shell');
  if (withTerminal) {
    requireFile(terminalVite, 'Terminal dependencies missing: npm ci --prefix apps/terminal');
    if (c.mode === 'preview') requireFile(join(terminalDir, 'dist/index.html'), 'Build first: npm run build:terminal');
  }
  if (c.mode === 'preview') requireFile(join(shellDir, 'dist/index.html'), 'Build first: npm run build:shell');
  let aiRaw = withHost ? readAiConfig(c.aiConfig) : undefined;
  if(c.bootstrap){
    ensureStoreKind(c.store,'development');
    const {createBootstrapStore,loadBootstrapVault}=await import('./v01-ai-bootstrap.mjs');
    aiRaw=createBootstrapStore(c.store,loadBootstrapVault(root)).load();
  }
  const started=performance.now();
  const elapsed=()=>Math.round(performance.now()-started);
  let host, shell, terminal, reader, modeTerminal, requested = false, sent = false, ready = false;
  function stop() {
    requested = true;
    modeTerminal?.close();
    if (host && !host.closed && host.p.connected && !sent) {
      sent = true;
      host.p.send('ws-release:shutdown', e => {
        if (e) console.error('Host shutdown not confirmed; do not delete its workspace lock.');
      });
    }
    if (shell && !shell.closed) shell.p.kill();
    if (terminal && !terminal.closed) terminal.p.kill();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    if (withHost) await portFree(c.hostPort);
    if (withShell) await portFree(c.shellPort);
    if (withTerminal) await portFree(c.terminalPort);
    if (requested) return;
    const shellOrigin = withShell ? 'http://127.0.0.1:' + c.shellPort : undefined;
    const terminalOrigin = withTerminal ? 'http://127.0.0.1:' + c.terminalPort : undefined;
    reader = createInterface({ input: process.stdin, terminal: false });
    reader.on('line', line => { if (line.trim().toLowerCase() === 'q') stop(); else modeTerminal?.line(line.trim()); });
    // stdin EOF means the operator can no longer answer a pending parent prompt:
    // acknowledge it as denied immediately instead of waiting for the Host timeout.
    reader.on('close', () => { modeTerminal?.close(); });
    console.log('DEV ONLY | store=' + c.store + ' | Host=' + c.hostPort + ' | Shell=' + c.shellPort + (withTerminal ? ' | Terminal=' + c.terminalPort : ''));
    console.log('Host API: ' + url(c.hostPort) + '/');
    console.log('Shell URL: ' + url(c.shellPort) + '/'+ (withShell?' (this launcher)':' (start separately; not verified by Host-only mode)'));
    if (withTerminal) console.log('Terminal URL: ' + terminalOrigin + '/');
    console.log('Save documents first; then enter q + Enter or Ctrl+C to stop owned processes.');
    if (withHost) {
      if(c.bootstrap)console.log('AI APPROVAL MODE: '+(c.approvalModeExplicit?(c.approvalMode==='personal'?'PERSONAL (trusted local plugins; configuration and probes skip per-operation approval)':'STRICT (Windows approval for each configuration operation)'):'RESTORE (strict if no trusted saved preference)'));
      if(c.bootstrap&&c.projectAuthorization)console.log('PROJECT AUTHORIZATION: enabled for development managed Store (native confirmation per change).');
      ensureStoreKind(c.store,'development',{create:true});
      host = child(['--experimental-strip-types', ipcEntry, hostEntry, '--workspace-store', c.store, String(c.hostPort), ...(withTerminal?['--terminal','--terminal-origin',terminalOrigin]:[]), ...(c.bootstrap?['--ai-approval',c.approvalModeExplicit?c.approvalMode:'auto']:[]), ...(c.projectAuthorization?['--project-authorization']:[])], root, childEnv(process.env, c.hostPort, aiRaw), true);
      if(c.bootstrap)modeTerminal=attachAiModeTerminal(host.p);
      console.log('Host PID: ' + host.p.pid);
    }
    let h = {state:'not-probed'};
    const deadline = Date.now() + 30000;
    while (!requested && !host?.closed && Date.now() < deadline) {
      if (!withHost || host.ready) h = await probeDevEndpoint(c.hostPort,'/api/health');
      if (h.state==='ready') break;
      await delay(150);
    }
    if (requested) return;
    if (h.state!=='ready' || host?.closed) throw Error('Managed Host not ready on ' + url(c.hostPort)+' | '+(host?.closed?'owned process exited '+String(host.code):h.state)+' | run npm run dev:doctor with the same store and ports; do not delete workspace.lock');
    console.log('Host ready after '+elapsed()+' ms');
    if(withHost){
      const history=h.diagnosticHistory??'unconfirmed';
      console.log('DIAGNOSTIC HISTORY: '+history);
      if(history!=='ready')console.log('Diagnostic history not confirmed; live observations remain independent. On Windows, close Host normally and run npm run build:diagnostic-native if the module is missing. Do not delete history files or workspace.lock to repair permissions.');
    }
    if (withShell) {
      shell = child([vite, ...(c.mode === 'preview' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(c.shellPort), '--strictPort'], shellDir, childEnv(process.env, c.hostPort, undefined, {
        ...(terminalOrigin ? { terminalOrigin } : {}),
        ...(shellOrigin ? { shellOrigin } : {}),
      }));
      console.log('Shell PID: ' + shell.p.pid);
      if (withTerminal) {
        terminal = child([terminalVite, ...(c.mode === 'preview' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(c.terminalPort), '--strictPort'], terminalDir, childEnv(process.env, c.hostPort, undefined, { shellOrigin }));
        console.log('Terminal PID: ' + terminal.p.pid);
      }
      const probeTerminal = async () => {
        if (!withTerminal) return 'unused';
        try {
          const r = await fetch(terminalOrigin + '/', { signal: AbortSignal.timeout(1500), redirect: 'error' });
          if (!r.ok) return 'http-' + r.status;
          return (r.headers.get('content-type') ?? '').includes('text/html') ? 'ready' : 'not-html';
        } catch { return 'unreachable'; }
      };
      const deadline = Date.now() + 30000;
      let lastProxy='not-probed', lastUi='not-probed', lastTerminal='not-probed';
      while (!requested && !shell.closed && !host?.closed && !terminal?.closed && Date.now() < deadline) {
        const [direct, proxied, ui, terminalUi] = await Promise.all([
          probeDevEndpoint(c.hostPort,'/api/health'), probeDevEndpoint(c.shellPort,'/api/health'),
          probeDevEndpoint(c.shellPort,'/'), probeTerminal()
        ]);
        lastProxy=proxyStatus(direct,proxied);lastUi=ui.state;lastTerminal=terminalUi;
        if (['workspace-match','identity-not-available'].includes(lastProxy)&&ui.state==='ready'&&(!withTerminal||terminalUi==='ready')) { ready=true;break; }
        await delay(150);
      }
      if(!requested&&!ready)console.error('Shell readiness: proxy='+lastProxy+' | UI='+lastUi+(withTerminal?' | Terminal='+lastTerminal:'')+' | run npm run dev:doctor with the same store and ports');
      if(ready)console.log('Shell ready after '+elapsed()+' ms | proxy='+lastProxy+(withTerminal?' | Terminal ready':''));
    } else ready = true;
    if (requested) return;
    if (!ready || shell?.closed || host?.closed || terminal?.closed) throw Error('Shell/Host readiness not confirmed');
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
    console.log('Startup total: '+elapsed()+' ms');
    await Promise.race([host?.done, shell?.done, terminal?.done].filter(Boolean));
    if (!requested) { console.error('Owned process stopped unexpectedly'); process.exitCode = 1; }
  } finally {
    stop();
    // Host closes through production IPC, never taskkill/force or lock deletion.
    const shutdownResults=await Promise.all([
      ...(host?[waitForOwnedExit('Host',host)]:[]),
      ...(shell?[waitForOwnedExit('Shell',shell)]:[]),
      ...(terminal?[waitForOwnedExit('Terminal',terminal)]:[]),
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
