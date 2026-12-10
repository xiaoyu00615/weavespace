/**
 * UI-F03-B4-R3-PRE 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1～B4-R2 相同：把一处关键判定改坏 → 只跑套件 122 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M-PRE1 | 关闭入口忽略保存锁（先发同步/关闭再说） | PRE-01 |
 * | M-PRE2 | 关闭入口忽略 live 未保存草稿（直接关整份） | PRE-02 |
 * | M-PRE3 | 底层最后一格只信 Host 的脏判据（本地草稿不管） | PRE-02 |
 * | M-PRE4 | 单格关闭恢复 `keepRecord: false`（实例变少就连记录一起删） | PRE-03 |
 * | M-PRE5 | 编辑响应回填不核文档生命周期（只比会话） | PRE-04 |
 * | M-PRE6 | demo 未保存草稿绕过丢弃确认 | PRE-06 |
 *
 * 用法：node docs/evidence/ui-f03-b4-r3-pre/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/122-s11uif03b4r2-instance-close-arbitration.test.ts';

const CLOSE_VIEW = 'apps/shell/src/state/close-view.ts';
const ACTIONS = 'apps/shell/src/state/view-instance-actions.ts';
const IDENTITY = 'apps/shell/src/state/doc-identity.ts';

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/* 逐处替换：先归一化换行比较，再按原文件的换行风格写回。 */
function patch(file, from, to) {
  const original = readFileSync(file, 'utf8');
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const normalized = original.split('\r\n').join('\n');
  const hits = normalized.split(from).length - 1;
  if (hits !== 1) throw new Error(`${file}：变异点命中 ${hits} 次（应为 1）\n${from}`);
  writeFileSync(file, normalized.replace(from, to).split('\n').join(eol), 'utf8');
}

const SAVING_GATE =
  "  if (gates.isSaving(docId)) return { kind: 'refuse', errorCode: 'ERR_SAVE_IN_PROGRESS' };\n";

const LIVE_DRAFT_REFUSAL =
  "    if (tab.mode === 'live') return { kind: 'refuse', errorCode: 'ERR_DRAFT_UNSAVED' };\n";

const DEMO_CONFIRM = '      if (!deps.confirmDiscard()) {';

const LOW_LEVEL_DRAFT_GATE =
  '      const tab = tabOf(instance.docId);\n' +
  "      if (tab !== undefined && tab.mode === 'live' && tab.dirty) {\n" +
  "        return { status: 'blocked', errorCode: 'ERR_DRAFT_UNSAVED' };\n" +
  '      }\n';

const KEEP_RECORD = '      return await closeOne(viewInstanceId, { keepRecord: true, transaction: begun.tx });';

const LIFECYCLE_CHECK = '  if (current.lifecycle !== captured.lifecycle) return null;';

const mutations = [
  {
    id: 'M-PRE1',
    desc: '关闭入口忽略保存锁（保存已经持锁也照旧往下走）',
    edits: [{ file: CLOSE_VIEW, from: SAVING_GATE, to: '  /* MUTATED: 入口不看保存锁 */\n' }],
  },
  {
    id: 'M-PRE2',
    desc: '关闭入口忽略 live 未保存草稿（改走 demo 的确认分支）',
    edits: [
      { file: CLOSE_VIEW, from: LIVE_DRAFT_REFUSAL, to: '    /* MUTATED: live 也当 demo 处理 */\n' },
    ],
  },
  {
    id: 'M-PRE3',
    desc: '底层最后一格只信 Host 的脏判据（本地草稿不管）',
    edits: [{ file: ACTIONS, from: LOW_LEVEL_DRAFT_GATE, to: '      /* MUTATED: 只信 Host */\n' }],
  },
  {
    id: 'M-PRE4',
    desc: '单格关闭恢复 keepRecord:false（实例变少就连记录一起删）',
    edits: [
      {
        file: ACTIONS,
        from: KEEP_RECORD,
        to: '      return await closeOne(viewInstanceId, { keepRecord: false, transaction: begun.tx });',
      },
    ],
  },
  {
    id: 'M-PRE5',
    desc: '编辑响应回填不核文档生命周期（只比会话）',
    edits: [{ file: IDENTITY, from: LIFECYCLE_CHECK, to: '  /* MUTATED: 不核生命周期 */\n' }],
  },
  {
    id: 'M-PRE6',
    desc: 'demo 未保存草稿绕过丢弃确认（确认结果当通过）',
    edits: [{ file: CLOSE_VIEW, from: DEMO_CONFIRM, to: '      if (false) {' }],
  },
];

function runSuite() {
  const result = spawnSync('node', ['--test', '--experimental-strip-types', SUITE], {
    cwd: REPO,
    env: { ...process.env, TMP, TEMP: TMP, TMPDIR: TMP },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const failed = [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1].trim());
  return {
    pass: Number((text.match(/^# pass (\d+)$/m) ?? [])[1] ?? -1),
    fail: Number((text.match(/^# fail (\d+)$/m) ?? [])[1] ?? -1),
    failed: [...new Set(failed)],
  };
}

console.log('# UI-F03-B4-R3-PRE 变异报告（套件 122）\n');
const report = [];
for (const mutation of mutations) {
  const files = [...new Set(mutation.edits.map((edit) => edit.file))];
  const originals = new Map(files.map((file) => [file, readFileSync(join(REPO, file), 'utf8')]));
  const before = new Map(files.map((file) => [file, sha(join(REPO, file))]));

  try {
    for (const edit of mutation.edits) patch(join(REPO, edit.file), edit.from, edit.to);
    const outcome = runSuite();
    report.push({ ...mutation, ...outcome });
    console.log(
      `${mutation.id.padEnd(8)} ${outcome.fail > 0 ? 'BITTEN ' : 'SURVIVED'} fail=${outcome.fail} pass=${outcome.pass}`,
    );
    for (const name of outcome.failed) console.log('        -', name);
  } finally {
    for (const file of files) writeFileSync(join(REPO, file), originals.get(file), 'utf8');
  }

  const restored = files.every((file) => sha(join(REPO, file)) === before.get(file));
  console.log(`        restored=${restored}`);
  report[report.length - 1].restored = restored;
  if (!restored) throw new Error(`${mutation.id}：源码没有逐字节还原`);
}

console.log('\n=== 汇总 ===');
console.log(
  `${report.filter((item) => item.fail > 0).length}/${report.length} 个变异被咬住；` +
    `全部还原 = ${report.every((item) => item.restored)}`,
);
