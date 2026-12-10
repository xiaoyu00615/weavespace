/**
 * UI-F03-B3-R1 变异探针（证据工具，不参与产品代码）。
 *
 * 做法沿用前几轮：把一处关键判定改坏 → 只跑套件 117 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * 八个变异对应五组审查缺陷：
 *
 * | 变异 | 改坏的东西 | 期望被咬住的用例 |
 * |---|---|---|
 * | M-R1A | 已有文档向另一组打开时不补绑 Host View（A） | F01 / F02 |
 * | M-R1B | 去掉同组同文档的绑定单飞（A） | F03 |
 * | M-R2 | 去掉"响应会话必须等于发起会话"（B） | F07 |
 * | M-R3 | 去掉文档记录代次校验（B） | F06 |
 * | M-R4 | 关闭单格后不复核身份（C） | F10 |
 * | M-R5 | 去掉整份关闭期间的绑定守卫（C） | F09 |
 * | M-R6 | 允许重新绑定已关闭的 Host View（D） | F13 |
 * | M-R7 | 释放失败不留痕（B/D） | F15 |
 * | M-R8 | 绑定后用 getState 复核（真实 React 时序） | F21 |
 * | M-R9 | 关闭整份文档时不去重（同一 View 关两次） | F22 |
 *
 * 用法：node docs/evidence/ui-f03-b3-r1/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/117-s11uif03b3r1-view-lifecycle.test.ts';

const OPENER = 'apps/shell/src/state/open-document.ts';
const ACTIONS = 'apps/shell/src/state/view-instance-actions.ts';
const LIFECYCLE = 'apps/shell/src/state/view-lifecycle.ts';
const REDUCER = 'apps/shell/src/state/workspace-reducer.ts';

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

const mutations = [
  {
    id: 'M-R1A',
    file: OPENER,
    desc: '已有文档向另一组打开时不补绑 Host View（A：第二格永远 pending）',
    from: '        if (needsBinding && deps.openInGroup) {',
    to: '        if (false && needsBinding && deps.openInGroup) {',
  },
  {
    id: 'M-R1B',
    file: ACTIONS,
    desc: '去掉同组同文档的绑定单飞（A：并发造出两个 View）',
    from: '    const running = binding.get(`${docId}::${groupId}`);',
    to: '    const running = undefined as Promise<OpenInGroupOutcome> | undefined;',
  },
  {
    id: 'M-R2',
    file: LIFECYCLE,
    desc: '去掉"响应会话必须等于发起会话"（B：外来会话的 View 被绑上）',
    from:
      "  if (responseSessionId !== undefined && (responseSessionId ?? null) !== captured.sessionId) {\n" +
      "    return { owned: false, reason: 'session-mismatch' };\n" +
      '  }',
    to: '  /* MUTATED: 不核对响应自己的会话 */',
  },
  {
    id: 'M-R3',
    file: LIFECYCLE,
    desc: '去掉文档记录代次校验（B：关闭重开后的旧响应绑到新记录）',
    from:
      '  if (docLifecycleOf(state, captured.docId) !== captured.lifecycle) {\n' +
      "    return { owned: false, reason: 'lifecycle-changed' };\n" +
      '  }',
    to: '  /* MUTATED: 不核对文档记录代次 */',
  },
  {
    id: 'M-R4',
    file: ACTIONS,
    desc: '关闭单格后不复核身份（C：旧响应删掉被替换的新实例）',
    from:
      '    if (\n' +
      '      current.docId !== captured.docId ||\n' +
      '      (current.hostViewId ?? null) !== (captured.hostViewId ?? null) ||\n' +
      '      docLifecycleOf(now, captured.docId) !== captured.lifecycle\n' +
      '    ) {\n' +
      "      return { status: 'stale', errorCode: null };\n" +
      '    }',
    to: '    /* MUTATED: 不核对关闭响应的身份 */',
  },
  {
    id: 'M-R5',
    file: ACTIONS,
    desc: '去掉整份关闭期间的绑定守卫（C：关闭中仍可绑新实例）',
    from:
      "    if (closingDocs.has(docId)) {\n" +
      "      return { status: 'rejected', hostViewId: null, errorCode: 'ERR_CLOSE_IN_PROGRESS' };\n" +
      '    }',
    to: '    /* MUTATED: 不拦关闭期间的绑定 */',
  },
  {
    id: 'M-R6',
    file: REDUCER,
    desc: '允许重新绑定已关闭的 Host View（D：退役表失效）',
    from: '  if (retired.includes(candidate)) return null;',
    to: '  /* MUTATED: 不查退役表 */',
  },
  {
    id: 'M-R8',
    file: ACTIONS,
    desc: '派发后立刻 getState 复核绑定（A：React 提交前读到旧状态，放掉刚绑的 View）',
    from: '    const bound = instanceFor(projected.viewInstances, groupId, docId);',
    to: '    const bound = instanceFor(deps.getState().viewInstances, groupId, docId);',
  },
  {
    id: 'M-R9',
    file: ACTIONS,
    desc: '关闭整份文档时按"再读一次状态"判断进度（C：同一个 View 被关两次）',
    from:
      '        const pending = instancesOfDoc(deps.getState().viewInstances, docId).filter(\n' +
      '          (instance) => !handled.has(instance.viewInstanceId),\n' +
      '        );',
    to: '        const pending = instancesOfDoc(deps.getState().viewInstances, docId);',
  },
  {
    id: 'M-R7',
    file: LIFECYCLE,
    desc: '释放失败不留痕（B/D：失败被当成成功）',
    from: '  } catch {\n    return keep(\'ERR_STORAGE_IO\');\n  }',
    to: "  } catch {\n    return { released: true, errorCode: null };\n  }",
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
  const hits = original.split(mutation.from).length - 1;
  if (hits !== 1) throw new Error(`${mutation.id}：变异点命中 ${hits} 次（应为 1）`);

  writeFileSync(path, original.replace(mutation.from, mutation.to), 'utf8');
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
