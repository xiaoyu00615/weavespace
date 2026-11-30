/**
 * UI-F03-B4-R3 变异探针（证据工具，不参与产品代码）。
 *
 * 做法与 R1～B4-R3-PRE 相同：把一处关键判定改坏 → 只跑套件 123 → 记录失败用例 →
 * 还原 → 用完整 SHA-256 确认逐字节一致。
 *
 * | 变异 | 改坏的东西 | 期望被咬住 |
 * |---|---|---|
 * | M1 | 递归渲染第二个子节点复制第一个（退回"只看得到一格"） | H16（结构守卫） |
 * | M2 | 调比例时总是拿**根**分割节点的 nodeId（内层拖动改外层） | H04 |
 * | M3 | 分割时不给新组登记（留下"有窗格没有组"） | H01 / H05 … |
 * | M4 | 收起窗格时顺手把该组实例抹掉（等于释放 Host View） | H05 / H07 / H08 |
 * | M5 | 活动文档改回读 `panes.primary` 投影 | H16（焦点守卫） |
 * | M6 | 新实例直接抄源组的 hostViewId（两个实例共用一个 View） | H18 —— 预期**存活**：模型层 `claimHostViewId` 是第二道闸，单层失效被它兜住；判别力由 M11 证明 |
 * | M7 | 不可表达布局照旧写入快照（有损覆盖） | H13 / H19（REVIEW-FIX 后多咬住单窗格双槽） |
 * | M8 | 迟到绑定一律激活（抢回焦点 / 重新显示休眠组） | H17 |
 * | M9 | 分割不看窗格上限 | H12 —— 预期**存活**：`splitPane` 模型自身拒绝，reducer 这层是纵深防御 |
 * | M10 | 恢复休眠组时重新分配组身份（实例与组脱钩） | H07 |
 * | M11 | 两层同时失效：新实例抄源组 View，且占用检查放行（真的共用一个 View） | H01 / H08 / H11 / H15 / H18（证明 H18/H11 的"View 独立"断言真有判别力） |
 * | M12 | 去掉 `planLegacySlots` 的窗格数量守卫（三/四格掉进单格分支） | H22（REVIEW-FIX2 / FIX2-01） |
 * | M13 | 把"单视图 + 两槽同文档就丢掉第二槽"的推断式过滤加回去 | H21（REVIEW-FIX2 / FIX2-02） |
 *
 * 存活的变异不是"测试没用"，而是同一不变量有三层实现（界面预判 / reducer / 冻结模型），
 * 单层改坏仍被另一层兜住；M11 用"两层同时失效"把断言本身的分辨能力钉住。
 *
 * 用法：node docs/evidence/ui-f03-b4-r3/mutate.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const TMP = 'C:\\Users\\Administrator\\AppData\\Local\\Temp';
const SUITE = 'tests/suites/123-s11uif03b4r3-recursive-workspace.test.ts';

const REDUCER = 'apps/shell/src/state/workspace-reducer.ts';
const WORKSPACE = 'apps/shell/src/components/SplitWorkspace.tsx';
const TOOLBAR = 'apps/shell/src/components/DocumentToolbar.tsx';
const PERSISTENCE = 'apps/shell/src/state/workspace-persistence.ts';
const ACTIVATION = 'apps/shell/src/state/group-activation.ts';
const OPERATIONS = 'apps/shell/src/state/layout-operations.ts';
const RESTORE = 'apps/shell/src/state/workspace-restore.ts';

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

const SECOND_CHILD = '        <WorkspaceLayoutNode node={node.children[1]} order={order} />';

const RESIZE_BY_ARG = '        splitNodeId: action.splitNodeId,';
const RESIZE_BY_ROOT =
  "        splitNodeId: state.layoutTree.root.type === 'split' ? state.layoutTree.root.nodeId : action.splitNodeId,";

const GROUP_REGISTRATION =
  '  const viewGroups = setGroupMode(\n' +
  '    ensureGroups(state.viewGroups, [action.groupId, action.newGroupId]),\n' +
  '    action.newGroupId,\n' +
  '    mode,\n' +
  '  );';

const COLLAPSE_BODY =
  '    case \'COLLAPSE_GROUP\': {\n' +
  '      const merged = mergePane(state.layoutTree, { groupId: action.groupId });\n' +
  '      if (!merged.ok) return state;\n';

const COLLAPSE_DROPS_VIEWS =
  COLLAPSE_BODY +
  '      /* MUTATED: 收起时把该组实例抹掉，等于释放 Host View */\n' +
  '      state = {\n' +
  '        ...state,\n' +
  '        viewInstances: Object.fromEntries(\n' +
  '          Object.entries(state.viewInstances).filter(([, item]) => item.groupId !== action.groupId),\n' +
  '        ),\n' +
  '      };\n';

const ACTIVE_DOC_FROM_FOCUS =
  '  const activeDocId =\n' +
  '    focusedInstanceId === null ? null : (state.viewInstances[focusedInstanceId]?.docId ?? null);';

const INSTANCE_NULL_VIEW =
  '      docId: anchor.docId,\n      groupId: action.newGroupId,\n      hostViewId: null,';

const PERSIST_GUARD =
  '  const slots = planLegacySlots(state);\n  if (!slots) return null;';
const PERSIST_GUARD_GONE =
  "  const slots = planLegacySlots(state) ?? { primaryGroupId: '', secondaryGroupId: null, layout: state.layout, splitPercent: state.splitRatio };";

/* M12：V1 只认单格与左右两格。去掉守卫后三/四格会掉进单格分支（有损覆盖）。 */
const PANE_COUNT_GUARD = '  if (panes.length !== 1 && panes.length !== 2) return null;';
const PANE_COUNT_GUARD_GONE = '  if (panes.length === 0) return null;';

/* M13：把"单视图 + 两槽同文档 = 脏数据"的推断式过滤加回去。 */
const SECONDARY_RESTORE =
  '    if (\n' +
  '      secondaryDocId !== null &&\n' +
  '      deps.getState().panes.secondary.docId === baseline.panes.secondary\n' +
  '    ) {';
const SECONDARY_RESTORE_INFERRED =
  '    if (\n' +
  '      secondaryDocId !== null &&\n' +
  "      !(snapshot.ui.layout !== 'vertical' && secondaryDocId === primaryDocId) &&\n" +
  '      deps.getState().panes.secondary.docId === baseline.panes.secondary\n' +
  '    ) {';

const ACTIVATE_WHEN_BODY = '  return group.activeViewInstanceId === request.expectedViewInstanceId;';

const PANE_LIMIT =
  '  if (layoutPaneCount(state.layoutTree) >= MAX_LAYOUT_PANES) return state;\n' +
  '  if (state.viewGroups[action.newGroupId] !== undefined) return state;';

/* M6 的第二层：`claimHostViewId` 是"两个实例不许共用一个 View"的最后一道闸。 */
const CLAIM_TAKEN = '  return hostViewIdTaken(instances, candidate, exceptViewInstanceId) ? null : candidate;';

const SHOW_REUSES_IDENTITY = '    newGroupId: action.groupId,';

const mutations = [
  {
    id: 'M1',
    desc: '递归渲染第二个子节点复制第一个（只剩一格可见）',
    edits: [{ file: WORKSPACE, from: SECOND_CHILD, to: '        <WorkspaceLayoutNode node={node.children[0]} order={order} />' }],
  },
  {
    id: 'M2',
    desc: '调比例固定用根的 splitNodeId（内层拖动会改外层）',
    edits: [{ file: REDUCER, from: RESIZE_BY_ARG, to: RESIZE_BY_ROOT }],
  },
  {
    id: 'M3',
    desc: '分割时不给新组登记（有窗格、没有组）',
    edits: [{ file: REDUCER, from: GROUP_REGISTRATION, to: '  const viewGroups = state.viewGroups;' }],
  },
  {
    id: 'M4',
    desc: '收起窗格时抹掉该组实例（等于释放 Host View）',
    edits: [{ file: REDUCER, from: COLLAPSE_BODY, to: COLLAPSE_DROPS_VIEWS }],
  },
  {
    id: 'M5',
    desc: '活动文档改回读 panes.primary 投影（第三格保存成 primary 的文档）',
    edits: [{ file: TOOLBAR, from: ACTIVE_DOC_FROM_FOCUS, to: '  const activeDocId = state.panes.primary.docId;' }],
  },
  {
    id: 'M6',
    desc: '新实例抄源组的 hostViewId（两个实例共用一个 View）',
    edits: [{ file: REDUCER, from: INSTANCE_NULL_VIEW, to: INSTANCE_NULL_VIEW.replace('hostViewId: null,', 'hostViewId: anchor.hostViewId,') }],
  },
  {
    id: 'M7',
    desc: '不可表达布局照旧写入 V1 快照（有损覆盖）',
    edits: [{ file: PERSISTENCE, from: PERSIST_GUARD, to: PERSIST_GUARD_GONE }],
  },
  {
    id: 'M8',
    desc: '迟到绑定一律激活（抢回焦点、重新显示休眠组）',
    edits: [{ file: ACTIVATION, from: ACTIVATE_WHEN_BODY, to: '  return true; /* MUTATED */' }],
  },
  {
    id: 'M9',
    desc: '分割不看窗格上限',
    edits: [{ file: REDUCER, from: PANE_LIMIT, to: '  if (state.viewGroups[action.newGroupId] !== undefined) return state;' }],
  },
  {
    id: 'M10',
    desc: '恢复休眠组时重新分配组身份（实例与组脱钩）',
    edits: [{ file: REDUCER, from: SHOW_REUSES_IDENTITY, to: "    newGroupId: `${action.groupId}:restored`," }],
  },
  {
    id: 'M11',
    desc: '两层同时失效：新实例抄源组 View，且占用检查放行（真的共用一个 View）',
    edits: [
      { file: REDUCER, from: INSTANCE_NULL_VIEW, to: INSTANCE_NULL_VIEW.replace('hostViewId: null,', 'hostViewId: anchor.hostViewId,') },
      { file: REDUCER, from: CLAIM_TAKEN, to: '  return candidate; /* MUTATED */' },
    ],
  },
  {
    id: 'M12',
    desc: '去掉窗格数量守卫：三/四格掉进单格分支（写出有损快照）',
    edits: [{ file: OPERATIONS, from: PANE_COUNT_GUARD, to: PANE_COUNT_GUARD_GONE }],
  },
  {
    id: 'M13',
    desc: '恢复侧加回推断式过滤：单视图两槽同文档就丢掉第二槽',
    edits: [{ file: RESTORE, from: SECONDARY_RESTORE, to: SECONDARY_RESTORE_INFERRED }],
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

console.log('# UI-F03-B4-R3 变异报告（套件 123）\n');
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
      `${mutation.id.padEnd(5)} ${outcome.fail > 0 ? 'BITTEN ' : 'SURVIVED'} fail=${outcome.fail} pass=${outcome.pass}  ${mutation.desc}`,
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

const bitten = report.filter((item) => item.fail > 0).length;
console.log('\n=== 汇总 ===');
console.log(`${bitten}/${report.length} 个变异被咬住；全部还原 = ${report.every((item) => item.restored)}`);
writeFileSync(join(HERE, 'mutation-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
