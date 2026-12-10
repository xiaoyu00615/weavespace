/**
 * UI-F03-B4-R4-01-G 变异探针（只用于证明新测试有判别力）。
 *
 * 每个探针改一处生产判据 → 跑相关套件 → 按原始字节还原并核对 SHA-256。
 * 脚本放在系统临时目录，仓库内文件只在探针期间被临时改写，结束必须逐字节一致。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'D:/Workspace/projects/weavespace';
const OUT = join(process.env.TEMP, 'ui-f03-gsg');
const PERSIST = join(REPO, 'apps/shell/src/state/workspace-persistence.ts');
const EOL = (t) => (t.includes('\r\n') ? '\r\n' : '\n');
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

const results = [];
function runProbe(probe) {
  const before = sha(probe.file);
  const text = readFileSync(probe.file, 'utf8');
  const eol = EOL(text);
  const from = probe.from.replace(/\n/g, eol);
  const to = probe.to.replace(/\n/g, eol);
  if (!text.includes(from)) {
    results.push({ id: probe.id, status: 'BROKEN-PROBE', failed: [] });
    console.log(probe.id, 'BROKEN-PROBE（锚点未找到）');
    return;
  }
  writeFileSync(probe.file, text.replace(from, to), 'utf8');
  let failed = [];
  try {
    const env = {
      ...process.env,
      TEMP: 'C:/Users/Administrator/AppData/Local/Temp',
      TMP: 'C:/Users/Administrator/AppData/Local/Temp',
      TMPDIR: 'C:/Users/Administrator/AppData/Local/Temp',
    };
    try {
      execFileSync('node', ['--test', ...probe.suites], { cwd: REPO, env, stdio: 'pipe' });
    } catch (error) {
      const out = `${error.stdout ?? ''}${error.stderr ?? ''}`;
      failed = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
    }
  } finally {
    writeFileSync(probe.file, text, 'utf8');
  }
  const after = sha(probe.file);
  results.push({
    id: probe.id,
    title: probe.title,
    status: failed.length > 0 ? 'BITTEN' : 'SURVIVED',
    failed,
    shaBefore: before,
    shaAfter: after,
    restored: before === after,
  });
  console.log(probe.id, failed.length > 0 ? 'BITTEN' : 'SURVIVED', '|', failed.length, 'failed');
  for (const name of failed) console.log('   -', name);
}

const T124 = 'tests/suites/124-s11uif03b4r401-group-tabs.test.ts';
const T125 = 'tests/suites/125-s11uif03b4r401g-strict-guard.test.ts';
const T35 = 'tests/suites/35-s11c-r1-unsaved-contract.test.ts';
const T34 = 'tests/suites/34-s11c-r1-write-gate.test.ts';

/* M1：写入许可恒为 true —— 模拟"只要序列化得出来就照常覆盖旧快照"的旧行为。 */
runProbe({
  id: 'M1',
  title: '写入许可恒 true（成员关系缺口不再阻止覆盖）',
  file: PERSIST,
  from: `export function isLegacySnapshotWritable(state: WorkspaceState): boolean {
  const gaps = legacySnapshotGaps(state);
  return !gaps.shape && !gaps.membership;
}`,
  to: `export function isLegacySnapshotWritable(state: WorkspaceState): boolean {
  const gaps = legacySnapshotGaps(state);
  return !gaps.shape;
}`,
  suites: [T124, T125, T35],
});

/* M2：写入入口绕过许可，直接序列化 —— 证明保护点确实在写路径上。 */
runProbe({
  id: 'M2',
  title: 'serializeWorkspaceForWrite 跳过写入许可',
  file: PERSIST,
  from: `  if (!isLegacySnapshotWritable(state)) return null;
  return serializeWorkspace(state, options);`,
  to: `  return serializeWorkspace(state, options);`,
  suites: [T124, T125, T35],
});

/* M3：把判定塞进序列化器（错误修法）—— 序列化能力必须立刻变红。 */
runProbe({
  id: 'M3',
  title: '把成员关系判定塞进 serializeWorkspace（破坏序列化能力）',
  file: PERSIST,
  from: `  const key = options.workspaceKey;
  if (!key || !isWorkspaceKey(key)) return null;
  if (state.mode !== 'live') return null;`,
  to: `  const key = options.workspaceKey;
  if (!key || !isWorkspaceKey(key)) return null;
  if (state.mode !== 'live') return null;
  if (legacySnapshotGaps(state).membership) return null;`,
  suites: [T124, T125, T34],
});

console.log(JSON.stringify({ results }, null, 2));
writeFileSync(join(OUT, 'mutations-gsg.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2), 'utf8');
console.log('restored:', results.every((r) => r.restored !== false));
