import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('T9-S01 evidence index and T5-T8 result documents exist with their fixed facts', () => {
  for (const file of [
    'docs/evidence/terminal/t5-03-closure-summary.md',
    'docs/evidence/terminal/t6-closeout-summary.md',
    'docs/evidence/terminal/t7-05-project-binding-settings.md',
    'docs/evidence/terminal/t8-integration-acceptance-plan.md',
    'docs/evidence/terminal/t8-integration-acceptance.md',
    'docs/evidence/terminal/t9-final-audit-acceptance-plan.md',
    'docs/evidence/terminal/t5-t7-change-summary.md'
  ]) {
    assert.equal(existsSync(join(root, file)), true, 'missing evidence document ' + file);
  }
  const t8 = read('docs/evidence/terminal/t8-integration-acceptance.md');
  for (const needle of ['cf39bda1', '#30', '51619745967', '生产代码未改动', 'lifecycle-165-clean-stdout.txt']) {
    assert.ok(t8.includes(needle), 'T8 acceptance record missing ' + needle);
  }
  const t7 = read('docs/evidence/terminal/t7-05-project-binding-settings.md');
  assert.ok(t7.includes('T7 全部切片'), 'T7 closeout index must stay present');
  const t6 = read('docs/evidence/terminal/t6-closeout-summary.md');
  assert.ok(t6.includes('T6'), 'T6 closeout summary must stay present');
  const t9plan = read('docs/evidence/terminal/t9-final-audit-acceptance-plan.md');
  for (const heading of ['## 1. 目标', '## 3. 冻结决策', '## 4. 执行步骤', '## 7. 退出条件']) {
    assert.ok(t9plan.includes(heading), 'T9 plan missing section ' + heading);
  }
  assert.ok(t9plan.includes('npm run dev -- --terminal'), 'T9 plan must record the local acceptance launch command');
});

test('T9-S02 frozen defaults, DSH off, CSP and pinned dependencies stay unchanged', () => {
  const manifest = JSON.parse(read('plugins/terminal/manifest.json'));
  assert.notEqual(manifest.activate, true, 'terminal manifest must not opt into activation');
  assert.deepEqual(manifest.requestedPermissions ?? [], []);
  const registry = read('apps/shell/src/capabilities/registry.ts');
  assert.match(registry, /\{\s*manifest:\s*terminalManifest[^}]*activate:\s*false\s*\}/);
  const preferences = read('apps/shell/src/preferences/workbench-preferences.ts');
  assert.match(preferences, /if \(pluginId === DSH_AGENT_PLUGIN_ID\) return false;/);
  const origin = read('packages/contracts/terminal-origin.ts');
  assert.ok(origin.includes("style-src 'self' 'unsafe-inline'"));
  assert.ok(origin.includes('frame-ancestors'));
  assert.equal(origin.includes('postMessage'), false, 'terminal origin surface must not add a postMessage bridge');
  const terminalPkg = JSON.parse(read('apps/terminal/package.json'));
  assert.equal(terminalPkg.version, '0.1.5-rc.1');
  assert.equal(terminalPkg.dependencies['@xterm/xterm'], '5.5.0');
  assert.equal(terminalPkg.dependencies['@xterm/addon-fit'], '0.10.0');
  assert.equal(Object.keys(terminalPkg.dependencies).filter((name) => name.startsWith('@xterm/')).length, 2,
    'no extra xterm addons may be added');
  const scan = read('tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs');
  for (const needle of ['localStorage', 'sessionStorage', 'postMessage', 'WebSocket', 'clipboard']) {
    assert.ok(scan.includes(needle), 'T6-5 scan rule missing ' + needle);
  }
});

test('T9-S03 main developer launcher workflow installs terminal dependencies for the opt-in test', () => {
  const workflow = read('.github/workflows/v01-developer-launcher.yml');
  assert.ok(workflow.includes('npm ci --prefix apps/shell'), 'existing shell install must remain');
  assert.ok(workflow.includes('npm ci --prefix apps/terminal'),
    'developer launcher workflow must install apps/terminal deps required by T6-1 opt-in launcher test');
  const installIndex = workflow.indexOf('name: Install locked dependencies');
  const testIndex = workflow.indexOf('name: Real launcher contracts');
  const terminalInstall = workflow.indexOf('npm ci --prefix apps/terminal');
  assert.ok(installIndex >= 0 && testIndex > installIndex, 'launcher workflow step order must stay intact');
  assert.ok(terminalInstall > installIndex && terminalInstall < testIndex,
    'terminal install must happen inside Install locked dependencies before Real launcher contracts');
  assert.ok(workflow.includes('npm run test:dev-launcher'), 'real launcher contracts step must remain unchanged');
  assert.ok(workflow.includes('git diff --exit-code HEAD --'), 'source integrity step must remain');
  assert.match(workflow, /branches:\s*\[[^\]]*\bmain\b[^\]]*\]/, 'developer launcher workflow must still run on main');
});

test('T9-S05 main AI provider settings workflow installs terminal dependencies for the shared launcher test', () => {
  const workflow = read('.github/workflows/v01-ai-provider-settings.yml');
  assert.ok(workflow.includes('npm ci --prefix apps/shell'), 'existing shell install must remain');
  assert.ok(workflow.includes('npm ci --prefix apps/terminal'),
    'AI provider settings workflow must install apps/terminal deps required by test:dev-launcher');
  const installIndex = workflow.indexOf('name: Install locked dependencies');
  const launcherIndex = workflow.indexOf('name: Integrated developer launcher and AI bootstrap');
  const terminalInstall = workflow.indexOf('npm ci --prefix apps/terminal');
  assert.ok(installIndex >= 0 && launcherIndex > installIndex);
  assert.ok(terminalInstall > installIndex && terminalInstall < launcherIndex,
    'terminal install must happen before the shared launcher/bootstrap step');
  assert.ok(workflow.includes('npm run test:dev-launcher'), 'shared launcher step must remain unchanged');
  assert.match(workflow, /branches:\s*\[[^\]]*\bmain\b[^\]]*\]/, 'workflow must still run on main');
});

test('T9-S04 terminal CI workflow keeps T8 triggers and steps intact', () => {
  const workflow = read('.github/workflows/terminal-04-ui.yml');
  assert.ok(workflow.includes('wip/terminal-t8-integration-20261224'));
  assert.ok(workflow.includes('wip/terminal-t5-03-closure-20261219'));
  for (const step of [
    'T7-4 real Windows PowerShell conflict integration test',
    'T8 integration static and security regression tests',
    'T8 real Chrome real-Shell product E2E test',
    'T8 real Chrome built preview terminal test',
    'T8 real Windows fault and limit matrix test'
  ]) {
    assert.ok(workflow.includes(step), 'terminal workflow missing step ' + step);
  }
  const t9plan = read('docs/evidence/terminal/t9-final-audit-acceptance-plan.md');
  assert.ok(t9plan.includes('不新增/升级依赖'), 'T9 plan must record dependency freeze');
  assert.ok(t9plan.includes('v0.1.5-rc.1'), 'T9 plan must record unchanged tag/version baseline');
});

// CI-01: retain the historical T9 checks and freeze continuous trigger coverage.
test('CI01 continuous terminal regression triggers cover shared code and exclude ordinary docs', () => {
  const source = read('.github/workflows/terminal-04-ui.yml');
  for (const input of [source, source.replace(/\r?\n/g, '\n'), source.replace(/\r?\n/g, '\r\n')]) {
    assertContinuousTrigger(input);
  }
});

function assertContinuousTrigger(input) {
  const workflow = input.replace(/\r\n/g, '\n');
  const trigger = workflow.split('\npermissions:')[0];
  const expected = ["apps/**","plugins/**","packages/**","contracts/**","config/**","tools/**","tests/**","package.json","package-lock.json","tsconfig.json",".github/workflows/terminal-04-ui.yml","docs/evidence/terminal/**"];
  for (const event of ['push', 'pull_request']) {
    const block = trigger.split('\n  ' + event + ':\n')[1]?.split(/\n  \w/)[0];
    assert.ok(block, 'missing event: ' + event);
    assert.match(block, /branches:\s*\[[^\]]*\bmain\b[^\]]*\]/);
    const actual = [...block.matchAll(/^      - '([^']+)'$/gm)].map(m => m[1]);
    assert.deepEqual(actual, expected, event + ' path coverage');
  }
  assert.match(trigger, /^  workflow_dispatch:/m);
  assert.ok(workflow.includes('ref: ${{ github.sha }}'));
  assert.ok(workflow.includes('node tools/build-terminal-launcher-native.mjs'));
  assert.ok(workflow.includes('if: always()'));
  assert.ok(workflow.includes('actions/upload-artifact@v4'));
}
