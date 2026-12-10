/**
 * UI-F03-B3-R3 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1/R2 相同：把一处关键判定改坏 → 只跑套件 119 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M-R3A | 吞掉 EditFlushResult（A） | E01 / E02 |
 * | M-R3B | 首次打开不看工作区代次（B） | E03 |
 * | M-R3C | 模式切换不落租约（C） | E05 / E06 |
 * | M-R3D | 忽略保存锁拒绝结论（C7） | E07 |
 * | M-R3E | 状态提交绕过权威入口（D） | E08 |
 * | M-R3F | 单飞等待方忽略补绑结论（B） | E04 |
 * | M-R3G | 中止切换后不回滚实例绑定（C） | E06 |
 * | M-R3H | 中止切换后不重排脏草稿（C2） | E06 |
 * | M-R3I | Host 拒绝关闭时仍继续切换（C6） | E11 |
 *
 * 用法：node docs/evidence/ui-f03-b3-r3/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/119-s11uif03b3r3-transaction-final.test.ts';

const OPS = 'apps/shell/src/state/doc-operations.ts';
const OPEN = 'apps/shell/src/state/open-document.ts';
const ARBITER = 'apps/shell/src/state/doc-arbiter.ts';
const CONTEXT = 'apps/shell/src/state/DocumentActionsContext.tsx';
const WORKSPACE = 'apps/shell/src/state/WorkspaceContext.tsx';
const SWITCH = 'apps/shell/src/state/mode-switch.ts';

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const mutations = [
  {
    id: 'M-R3A',
    file: OPS,
    desc: '吞掉编辑队列结论（A：ok:false 仍然进 Host close）',
    from:
      '    const queue = deps.queueOf(docId);\n' +
      '    if (queue !== null) {\n' +
      '      const settled = await settleEditsBeforeClose(queue, () => deps.draftOf(docId));\n' +
      '      if (!settled.ok) {\n' +
      "        return { status: 'blocked', closed: 0, errorCode: settled.errorCode };\n" +
      '      }\n' +
      '    }',
    to: '    /* MUTATED: 吞掉 EditFlushResult */',
  },
  {
    id: 'M-R3B',
    file: OPEN,
    desc: '首次打开不核对工作区代次（B：Live→Demo→Live 的旧响应仍然写入）',
    from:
      '    const worldGone = openWorldProblem(world, {\n' +
      '      mode: deps.getMode(),\n' +
      '      workspaceMode: deps.getState().workspaceMode,\n' +
      '      workspaceKey: deps.getState().workspaceKey,\n' +
      '      epoch: deps.workspaceEpoch?.() ?? null,\n' +
      '    });',
    to:
      '    const worldGone = openWorldProblem(world, {\n' +
      '      mode: deps.getMode(),\n' +
      '      workspaceMode: deps.getState().workspaceMode,\n' +
      '      workspaceKey: deps.getState().workspaceKey,\n' +
      '      epoch: world.epoch,\n' +
      '    });',
  },
  {
    id: 'M-R3C',
    file: ARBITER,
    desc: '模式切换不落租约（C：窗口期内新打开/新保存畅通无阻）',
    from: '      lease = begun;',
    to: '      void begun;',
  },
  {
    id: 'M-R3D',
    file: CONTEXT,
    desc: '忽略保存锁拒绝结论（C7：拿不到锁也照样发保存请求）',
    from:
      '        if (!arbiter.beginSave(docId)) {\n' +
      "          dispatch({ type: 'NOTICE', message: '该文档正在执行其它操作，暂时不能保存（草稿已保留）' });\n" +
      '          return;\n' +
      '        }',
    to: '        /* MUTATED: 不看 beginSave 的结论 */',
  },
  {
    id: 'M-R3E',
    file: WORKSPACE,
    desc: '状态提交绕过权威入口（D：只有渲染那一路拿到了 action）',
    from: '      store.dispatch(action);',
    to: '      /* MUTATED: 只走渲染，不落权威 */',
  },
  {
    id: 'M-R3F',
    file: OPEN,
    desc: '单飞等待方忽略补绑结论（B：失败被报告成打开成功）',
    from:
      "            if (bound.status === 'rejected' || bound.status === 'failed') {\n" +
      '              deps.dispatch({\n' +
      "                type: 'NOTICE',\n" +
      '                message: `无法在另一格打开 ${merged.title}：${bound.errorCode ?? \'未知原因\'}`,\n' +
      '              });\n' +
      '              return { ok: false, docId, errorCode: bound.errorCode };\n' +
      '            }',
    to: '            /* MUTATED: 忽略补绑结论 */',
  },
  {
    id: 'M-R3G',
    file: SWITCH,
    desc: '中止切换后不回滚实例绑定（C：实例指向已关闭的 View）',
    from:
      '    for (const item of released) {\n' +
      '      deps.dispatch({\n' +
      "        type: 'UNBIND_VIEW_INSTANCE',\n" +
      '        viewInstanceId: item.viewInstanceId,\n' +
      '        expectedHostViewId: item.hostViewId,\n' +
      '      });\n' +
      '    }',
    to: '    /* MUTATED: 不回滚实例绑定 */',
  },
  {
    id: 'M-R3H',
    file: SWITCH,
    desc: '中止切换后不重排脏草稿（C2：已接受的输入停在本地）',
    from: '    if (dirty.length > 0) deps.rescheduleDrafts?.(dirty);',
    to: '    /* MUTATED: 不重排队列 */',
  },
  {
    id: 'M-R3I',
    file: SWITCH,
    desc: 'Host 拒绝关闭时仍继续切换（C6：需要保护的草稿被清空）',
    from:
      "      if (outcome.status !== 'APPLIED') {\n" +
      '        /*\n' +
      '         * Host 拒绝（最后一个视图还有未保存内容 / 权限变化）：**不能**继续切换。\n' +
      '         * R2 在这里记一条待清理项然后照常清空草稿——那正是 C6 要修的行为。\n' +
      '         */\n' +
      '        return abort(\n' +
      "          outcome.errorCode ?? 'ERR_PERMISSION_DENIED',\n" +
      "          'Host 拒绝释放文档视图，已取消切换（草稿已保留）',\n" +
      '        );\n' +
      '      }',
    to: '      /* MUTATED: 拒绝也继续切换 */',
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
