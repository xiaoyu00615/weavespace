/**
 * UI-F03-B3-R4.1 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1～R4 相同：把一处关键判定改坏 → 只跑套件 120 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * 本轮新增两个针对"关闭中首次编辑的保存完整性"的探针（M-R41A / M-R41B）；
 * R4 的 8 个探针**全部重跑**，用来证明这次重构没有削弱它们的判别力。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M-R41A | queue=null 时直接回"同步成功"（R4 的行为） | D08 |
 * | M-R41B | 脏文档保存时不创建缺失队列 | D08 |
 * | M-R4A | 恢复 R3 的生命周期清理判断 | D01 |
 * | M-R4B | 允许复用上一代生命周期的队列 | D02 / D03 |
 * | M-R4C | 关闭收尾无条件删除队列 | D03 |
 * | M-R4D | 租约仍有效时就恢复草稿同步 | D04 |
 * | M-R4E | 首次同步失败后不允许再试当前草稿 | D05 |
 * | M-R4F | 后台恢复打开可以绕过模式切换租约 | D07 |
 * | M-R4G | 无条件归还编辑代次 | D03 |
 * | M-R4H | 关闭事务期间的输入仍然排队列（源码级断言） | D06 |
 *
 * 用法：node docs/evidence/ui-f03-b3-r4.1/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/120-s11uif03b3r4-recovery-closure.test.ts';

const QUEUES = 'apps/shell/src/state/doc-queues.ts';
const SWITCH = 'apps/shell/src/state/mode-switch.ts';
const EDIT_QUEUE = 'apps/shell/src/client/edit-queue.ts';
const OPEN = 'apps/shell/src/state/open-document.ts';
const CONTEXT = 'apps/shell/src/state/DocumentActionsContext.tsx';

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const mutations = [
  {
    id: 'M-R41A',
    file: QUEUES,
    desc: '恢复 R4 的行为：没有队列就直接回"同步成功"（D08：把旧 Core 内容当新草稿写盘）',
    from:
      '  if (!input.dirty) {\n' +
      '    return { result: { ok: true, lastSynced: input.buffer }, queue: null, created: false };\n' +
      '  }\n' +
      '  const queue = input.queues.ensure(input.docId, input.lifecycle, input.create);\n' +
      '  return { result: await flushLatest(queue, input.buffer), queue, created: true };',
    to: '  return { result: { ok: true, lastSynced: input.buffer }, queue: null, created: false };',
  },
  {
    id: 'M-R41B',
    file: QUEUES,
    desc: '脏文档保存时不创建缺失队列（D08：假同步成功）',
    from: '  if (!input.dirty) {',
    to: '  if (true) {',
  },
  {
    id: 'M-R4A',
    file: QUEUES,
    desc: '恢复 R3 的清理判据：只比"现在的生命周期"，记录已删就永远不清理（D01）',
    from:
      '  const queueDropped = input.queues.dropIfLifecycle(input.docId, input.lifecycleAtStart);\n' +
      '  const current = input.lifecycleNow();',
    to:
      '  const current = input.lifecycleNow();\n' +
      '  const queueDropped =\n' +
      '    current === input.lifecycleAtStart\n' +
      '      ? input.queues.dropIfLifecycle(input.docId, input.lifecycleAtStart)\n' +
      '      : false;',
  },
  {
    id: 'M-R4B',
    file: QUEUES,
    desc: '允许复用上一代生命周期的队列（D02：新文档的输入被排进旧队列）',
    from: '      if (existing !== undefined && existing.lifecycle === lifecycle) return existing.queue;',
    to: '      if (existing !== undefined) return existing.queue;',
  },
  {
    id: 'M-R4C',
    file: QUEUES,
    desc: '关闭收尾无条件删除队列（D03：迟到清理吃掉新记录的队列）',
    from:
      '  const queueDropped = input.queues.dropIfLifecycle(input.docId, input.lifecycleAtStart);',
    to:
      '  input.queues.drop(input.docId);\n' +
      '  const queueDropped = true;',
  },
  {
    id: 'M-R4D',
    file: SWITCH,
    desc: '租约还没解除就重排脏草稿（R3 的顺序；D04：重绑被自己的租约拒绝）',
    from:
      '    deps.arbiter.endModeSwitch(lease);\n' +
      '    /* 已经接受的输入必须继续被同步（中止期间没有排进队列）。 */',
    to: '    /* 已经接受的输入必须继续被同步（中止期间没有排进队列）。 */',
  },
  {
    id: 'M-R4E',
    file: EDIT_QUEUE,
    desc: '首次同步失败后不再重试当前草稿（D05：保存永远失败）',
    from:
      '  queue.schedule(latest);\n' +
      '  const second = await queue.flush();',
    to:
      '  if (!(first.ok || queue.lastSynced() !== null)) return first;\n' +
      '  queue.schedule(latest);\n' +
      '  const second = await queue.flush();',
  },
  {
    id: 'M-R4F',
    file: OPEN,
    desc: '后台恢复打开绕过模式切换租约（D07：切换期间建出无人管理的 View）',
    from:
      '      if (deps.isModeSwitching?.() === true) {\n' +
      '        if (!background) {\n' +
      "          deps.dispatch({ type: 'NOTICE', message: '正在切换工作区模式，请稍候再打开' });\n" +
      '        }\n' +
      "        return { ok: false, docId, errorCode: 'ERR_MODE_SWITCHING' };\n" +
      '      }',
    to:
      "      if (!background && deps.isModeSwitching?.() === true) {\n" +
      "        deps.dispatch({ type: 'NOTICE', message: '正在切换工作区模式，请稍候再打开' });\n" +
      "        return { ok: false, docId, errorCode: 'ERR_MODE_SWITCHING' };\n" +
      '      }',
  },
  {
    id: 'M-R4G',
    file: QUEUES,
    desc: '无条件归还编辑代次（D03：已重开的记录被抹掉在途读取的编辑证据）',
    from: '  if (forgotten) input.forget();',
    to: '  input.forget();',
  },
  {
    id: 'M-R4H',
    file: CONTEXT,
    desc: '关闭事务期间仍然排队列（D06 的源码级断言：旧 View 会被用来发编辑）',
    from:
      '        if (arbiter.isDocClosing(docId)) return;\n' +
      '        queueFor(docId, tab.sessionId, tab.projectId).schedule(text);',
    to: '        queueFor(docId, tab.sessionId, tab.projectId).schedule(text);',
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

const report = [];
for (const mutation of mutations) {
  const path = join(REPO, mutation.file);
  const original = readFileSync(path, 'utf8');
  const before = sha(path);
  /*
   * 工作区是 CRLF（`core.autocrlf=true`），而变异点用 LF 书写：
   * 先归一化比较，再按原文件的换行风格写回，确保还原后逐字节一致。
   */
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const normalized = original.split('\r\n').join('\n');
  const hits = normalized.split(mutation.from).length - 1;
  if (hits !== 1) throw new Error(`${mutation.id}：变异点命中 ${hits} 次（应为 1）`);

  const patched = normalized.replace(mutation.from, mutation.to).split('\n').join(eol);
  writeFileSync(path, patched, 'utf8');
  let outcome;
  try {
    outcome = runSuite();
  } finally {
    writeFileSync(path, original, 'utf8');
  }
  const restored = sha(path) === before;
  report.push({ ...mutation, ...outcome, restored });
  console.log(
    `${mutation.id.padEnd(7)} ${outcome.fail > 0 ? 'BITTEN ' : 'SURVIVED'} fail=${outcome.fail} pass=${outcome.pass} restored=${restored}`,
  );
  for (const name of outcome.failed) console.log('        -', name);
  if (!restored) throw new Error(`${mutation.id}：源码没有逐字节还原`);
}

console.log('\n=== 汇总 ===');
console.log(
  `${report.filter((item) => item.fail > 0).length}/${report.length} 个变异被咬住；` +
    `全部还原 = ${report.every((item) => item.restored)}`,
);
