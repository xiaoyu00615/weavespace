/**
 * UI-F03-B4-R1 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1～R4.1 相同：把一处关键判定改坏 → 只跑套件 121 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M-B4A | 恢复"关闭即删除实例"（忽略 retainInstance） | R1-01 / R1-02 / R1-03 / R1-08 |
 * | M-B4B | 摘绑时不退役旧 Host View | R1-01 / R1-06 |
 * | M-B4C | 摘绑时顺手删掉 ViewGroup 引用 | R1-01 / R1-03 / R1-07 |
 * | M-B4D | 最终关闭不清理 pending 实例 | R1-05 |
 * | M-B4E | Host 拒绝也当作释放成功 | R1-03 / R1-04 |
 * | M-B4F | 迟到响应误删新实例 | R1-10 |
 *
 * M-B4F 需要**同时**拆掉两道防线：服务层按身份返回 `stale`，reducer 再按
 * `expectedHostViewId` 拒绝。只拆一道时另一道仍然兜住——那说明产品有两层保护，
 * 而不是测试没有判别力。这里两处一起改，并把这一点写进报告。
 *
 * 用法：node docs/evidence/ui-f03-b4-r1/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/121-s11uif03b4r1-close-abort-pending-view.test.ts';

const ACTIONS = 'apps/shell/src/state/view-instance-actions.ts';
const REDUCER = 'apps/shell/src/state/workspace-reducer.ts';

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

const IDENTITY_CHECK =
  '    if (\n' +
  '      current.docId !== captured.docId ||\n' +
  '      (current.hostViewId ?? null) !== (captured.hostViewId ?? null) ||\n' +
  '      docLifecycleOf(now, captured.docId) !== captured.lifecycle\n' +
  '    ) {\n' +
  "      return { status: 'stale', errorCode: null };\n" +
  '    }';

const mutations = [
  {
    id: 'M-B4A',
    desc: '恢复原来"关闭即删除实例"的行为（忽略 retainInstance）',
    edits: [{ file: ACTIONS, from: '    if (options?.retainInstance === true) {', to: '    if (false) {' }],
  },
  {
    id: 'M-B4B',
    desc: '摘绑时不退役旧 Host View（旧 viewId 可以被重新挂回实例）',
    edits: [
      {
        file: REDUCER,
        from:
          '      const retiredViewIds = state.retiredViewIds.includes(action.expectedHostViewId)\n' +
          '        ? state.retiredViewIds\n' +
          '        : [...state.retiredViewIds, action.expectedHostViewId].slice(-MAX_RETIRED_VIEW_IDS);',
        to: '      const retiredViewIds = state.retiredViewIds;',
      },
    ],
  },
  {
    id: 'M-B4C',
    desc: '摘绑时顺手把实例从组里删掉（窗格变空、活动实例丢失）',
    edits: [
      {
        file: REDUCER,
        from:
          '      return withDerivedUi({\n' +
          '        ...state,\n' +
          '        viewInstances: bindHostView(state.viewInstances, action.viewInstanceId, null),\n' +
          '        retiredViewIds,\n' +
          '      });',
        to:
          '      return withDerivedUi({\n' +
          '        ...state,\n' +
          '        viewGroups: removeInstance(state.viewGroups, action.viewInstanceId),\n' +
          '        viewInstances: bindHostView(state.viewInstances, action.viewInstanceId, null),\n' +
          '        retiredViewIds,\n' +
          '      });',
      },
    ],
  },
  {
    id: 'M-B4D',
    desc: '最终关闭不清理 pending 实例（关闭永远收不了尾）',
    edits: [
      {
        file: ACTIONS,
        from:
          '      for (const id of toDetach) {\n' +
          "        apply({ type: 'CLOSE_VIEW_INSTANCE', viewInstanceId: id, keepRecord: true });\n" +
          '      }',
        to: '      /* MUTATED: 不摘除 pending 实例 */',
      },
    ],
  },
  {
    id: 'M-B4E',
    desc: 'Host 拒绝也当作释放成功（继续摘绑并最终删记录）',
    edits: [
      {
        file: ACTIONS,
        from:
          "      if (outcome.status !== 'APPLIED') {\n" +
          '        // Host 拒绝（最后一个脏视图）：**不动状态**，让草稿继续被守护\n' +
          "        return { status: 'blocked', errorCode: outcome.errorCode ?? null };\n" +
          '      }',
        to: '      /* MUTATED: 拒绝也当作成功 */',
      },
    ],
  },
  {
    id: 'M-B4F',
    desc: '迟到响应误删新实例（服务层身份复核 + reducer 归属核对，两道一起拆）',
    edits: [
      { file: ACTIONS, from: IDENTITY_CHECK, to: '    /* MUTATED: 不核对身份 */' },
      {
        file: REDUCER,
        from: '      if ((instance.hostViewId ?? null) !== action.expectedHostViewId) return state;',
        to: '      /* MUTATED: 不核对 View 归属 */',
      },
    ],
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
  const files = [...new Set(mutation.edits.map((edit) => edit.file))];
  const originals = new Map(files.map((file) => [file, readFileSync(join(REPO, file), 'utf8')]));
  const before = new Map(files.map((file) => [file, sha(join(REPO, file))]));

  try {
    for (const edit of mutation.edits) patch(join(REPO, edit.file), edit.from, edit.to);
    const outcome = runSuite();
    report.push({ ...mutation, ...outcome });
    console.log(
      `${mutation.id.padEnd(7)} ${outcome.fail > 0 ? 'BITTEN ' : 'SURVIVED'} fail=${outcome.fail} pass=${outcome.pass}`,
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
