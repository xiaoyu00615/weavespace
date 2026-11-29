/**
 * UI-F03-B3-R2 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1 相同：把一处关键判定改坏 → 只跑套件 118 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M-R2A | 生产装配只转发两个参数（A） | E01 |
 * | M-R2B | 恢复入口不转发选项（A） | E01 |
 * | M-R2C | 激活资格退回"发起时的布尔值"（A） | E03 |
 * | M-R2D | 关闭不检查保存锁（B） | E05 |
 * | M-R2E | 关闭不刷编辑队列（B） | E13 |
 * | M-R2F | 绑定响应不看模式代次（D） | E09 / E10 |
 * | M-R2G | 绑定响应不看关闭事务（B/D） | E06 |
 * | M-R2H | 关闭不看文档代次（C/D） | E07 |
 *
 * 用法：node docs/evidence/ui-f03-b3-r2/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/118-s11uif03b3r2-production-closure.test.ts';

const WIRING = 'apps/shell/src/state/workspace-wiring.ts';
const ACTIONS = 'apps/shell/src/state/view-instance-actions.ts';
const OPS = 'apps/shell/src/state/doc-operations.ts';

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const mutations = [
  {
    id: 'M-R2A',
    file: WIRING,
    desc: '打开入口只转发两个参数（A：isCurrent / activateWhen 静默丢失）',
    from: '      return deps.instanceActions.openInGroup(docId, groupId, options);',
    to: '      return deps.instanceActions.openInGroup(docId, groupId);',
  },
  {
    id: 'M-R2B',
    file: WIRING,
    desc: '恢复入口不转发选项（A：恢复 token 失效后仍会绑定）',
    from: '      const outcome = await deps.instanceActions.openInGroup(docId, groupId, options);',
    to: '      const outcome = await deps.instanceActions.openInGroup(docId, groupId);',
  },
  {
    id: 'M-R2C',
    file: ACTIONS,
    desc: '激活资格退回发起时的布尔值（A：迟到响应抢焦点）',
    from:
      '  const activationOf = (options?: OpenInGroupOptions): boolean => {\n' +
      '    if (options?.activateWhen) return options.activateWhen();\n' +
      '    return options?.activate !== false;\n' +
      '  };',
    to:
      '  const activationOf = (options?: OpenInGroupOptions): boolean => {\n' +
      '    return options?.activate !== false;\n' +
      '  };',
  },
  {
    id: 'M-R2D',
    file: OPS,
    desc: '关闭不检查保存锁（B：保存与关闭同时进行）',
    from:
      "  if (deps.arbiter.isSaving(docId)) {\n" +
      "    return { status: 'blocked', closed: 0, errorCode: 'ERR_SAVE_IN_PROGRESS' };\n" +
      '  }',
    to: '  /* MUTATED: 不看保存锁 */',
  },
  {
    id: 'M-R2E',
    file: OPS,
    desc: '关闭不刷编辑队列（B：已接受但未同步的输入被丢掉）',
    from:
      '    const queue = deps.queueOf(docId);\n' +
      '    if (queue) {\n' +
      '      try {\n' +
      '        await queue.flush();\n' +
      '      } catch {\n' +
      "        return { status: 'blocked', closed: 0, errorCode: 'ERR_EDIT_QUEUE_PENDING' };\n" +
      '      }\n' +
      '    }',
    to: '    /* MUTATED: 不刷队列 */',
  },
  {
    id: 'M-R2F',
    file: ACTIONS,
    desc: '绑定响应不看模式代次（D：A→B→A 之后旧 View 仍落地）',
    from: '    if (!verdict.owned || !stillCurrent || closedMeanwhile || modeStale) {',
    to: '    if (!verdict.owned || !stillCurrent || closedMeanwhile) {',
  },
  {
    id: 'M-R2G',
    file: ACTIONS,
    desc: '绑定响应不看关闭事务（B/D：关闭开始前发出的绑定会在关完之后建 View）',
    from: '    if (!verdict.owned || !stillCurrent || closedMeanwhile || modeStale) {',
    to: '    if (!verdict.owned || !stillCurrent || modeStale) {',
  },
  {
    id: 'M-R2H',
    file: ACTIONS,
    desc: '关闭不看文档代次（C/D：把用户重开的文档一起关掉）',
    from:
      '        if (docLifecycleOf(deps.getState(), docId) !== lifecycleAtStart) {\n' +
      '          /*\n' +
      '           * 文档已经被关掉又重开：这次关闭处理的是**上一份**记录。\n' +
      '           * 新记录与它的实例必须原样保留，结论只能是 blocked。\n' +
      '           */\n' +
      "          return { status: 'blocked', closed, errorCode: 'ERR_DOC_REOPENED' };\n" +
      '        }',
    to: '        /* MUTATED: 不看文档代次 */',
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
