/**
 * UI-F03-B4-R2 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1～B4-R1 相同：把一处关键判定改坏 → 只跑套件 122 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M-B4R2A | 允许选择正在关闭的实例（摘掉可用性判据） | R2-01 / R2-05 |
 * | M-B4R2B | 删除"请求真正发出前"的可用性复核 | R2-04 |
 * | M-B4R2C | 关闭方忽略在途编辑（不等空闲就发 close） | R2-03 |
 * | M-B4R2D | 最后一个实例绕过整份关闭的草稿保护 | R2-06 / R2-07 |
 * | M-B4R2E | 关闭侧忽略保存锁 | R2-08 |
 * | M-B4R2F | Host 拒绝关闭也当作释放成功（继续摘实例） | R2-06 / R2-10 |
 * | M-B4R2G | 迟到绑定挂回正在关闭 / 已关闭的实例 | R2-11a / R2-11b |
 *
 * 用法：node docs/evidence/ui-f03-b4-r2/mutate.mjs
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

const ARBITER = 'apps/shell/src/state/doc-arbiter.ts';
const ACTIONS = 'apps/shell/src/state/view-instance-actions.ts';
const INSTANCES = 'apps/shell/src/state/workspace-view-instances.ts';
const DISPATCH = 'apps/shell/src/state/edit-dispatch.ts';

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

const SEND_TIME_CHECK =
  '      assertOwnership();\n' +
  '      if (chosen !== null && !deps.isViewUsable(chosen)) {\n' +
  '        changedUnderneath = true;\n' +
  '        lastSelection = chosen;\n' +
  '        continue;\n' +
  '      }\n' +
  '      const outcome = await deps.applyEdit(';

const IDLE_WAIT =
  '    if (captured.hostViewId !== null && deps.arbiter.isViewInUse(captured.hostViewId)) {\n' +
  '      const idle = await deps.arbiter.awaitViewIdle(captured.hostViewId);\n' +
  "      if (!idle) return { status: 'blocked', errorCode: 'ERR_EDIT_IN_FLIGHT' };\n" +
  '    }\n';

const HOST_REJECT =
  "      if (outcome.status !== 'APPLIED') {\n" +
  '        // Host 拒绝（最后一个脏视图）：**不动状态**，让草稿继续被守护\n' +
  "        return { status: 'blocked', errorCode: outcome.errorCode ?? null };\n" +
  '      }\n';

const TARGET_GUARD = '      targetClosing ||\n      targetGone ||\n';

const mutations = [
  {
    id: 'M-B4R2A',
    desc: '允许选择正在关闭的实例（可用性判据不再排除在途关闭）',
    edits: [
      {
        file: INSTANCES,
        from: '  if (usability?.isInstanceClosing?.(instance.viewInstanceId) === true) return null;',
        to: '  /* MUTATED: 不看这一格是否正在关闭 */',
      },
    ],
  },
  {
    id: 'M-B4R2B',
    desc: '删除请求真正发出前的可用性复核（选完到发出去之间的窗口不再检查）',
    edits: [{ file: DISPATCH, from: SEND_TIME_CHECK, to: '      assertOwnership();\n      const outcome = await deps.applyEdit(' }],
  },
  {
    id: 'M-B4R2C',
    desc: '关闭方忽略在途编辑（不等 View 空闲就发 close）',
    edits: [{ file: ACTIONS, from: IDLE_WAIT, to: '    /* MUTATED: 关闭不等在途编辑 */\n' }],
  },
  {
    id: 'M-B4R2D',
    desc: '最后一个实例绕过整份关闭的草稿保护（当成普通单格关闭）',
    edits: [
      { file: ACTIONS, from: '    if (instancesOfDoc(state.viewInstances, instance.docId).length <= 1) {', to: '    if (false) {' },
    ],
  },
  {
    id: 'M-B4R2E',
    desc: '关闭侧忽略保存锁（保存正在用这个 View 也可以拆）',
    edits: [
      { file: ARBITER, from: "      if (saving.has(docId)) return { ok: false, errorCode: 'ERR_SAVE_IN_PROGRESS' };", to: '      /* MUTATED: 不看保存锁 */' },
    ],
  },
  {
    id: 'M-B4R2F',
    desc: 'Host 拒绝关闭也当作释放成功（继续摘实例、删记录）',
    edits: [{ file: ACTIONS, from: HOST_REJECT, to: '      /* MUTATED: 拒绝也当作成功 */\n' }],
  },
  {
    id: 'M-B4R2G',
    desc: '迟到绑定挂回正在关闭 / 已关闭的实例（去掉目标实例判据）',
    edits: [{ file: ACTIONS, from: TARGET_GUARD, to: '' }],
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

console.log('# UI-F03-B4-R2 变异报告（套件 122）\n');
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
