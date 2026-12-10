/**
 * UI-F03-B4-R4-01 变异探针（J 项）。
 *
 * 每个探针只改**一处**生产代码里的判据，跑套件 124（以及必要时的 123），然后
 * **逐字节**还原文件并核对 SHA-256。判据有效 = 至少有一条用例变红（BITTEN）；
 * 全部照绿 = SURVIVED，必须如实报告并解释原因。
 *
 * 攻击面（任务书 J 项逐条对应）：
 *
 * | 探针 | 攻击的缺陷 | 期望被哪条用例咬住 |
 * |---|---|---|
 * | M1 | 标签集合错误读取全局实例表（等价于"读全局 tabs 当标签栏"） | H01 |
 * | M2 | 激活一个标签时**改动其他组**的活动实例 | H03 |
 * | M3 | 关闭实例误调用**整份文档**关闭 | H06 / H08 |
 * | M4 | Host 拒绝/网络失败**仍然删除**标签 | H10 |
 * | M5 | 关掉活动标签后**选错**相邻标签（永远选第一个） | H07 |
 * | M6 | 无实例记录被**顺手删除**（忽略 `keepRecord`） | H12 |
 * | M7 | V1 成员关系判据失效（永远"可表达"）→ 披露被绕过 | H14 |
 * | M8 | 「已打开文档」把无实例记录**隐藏**掉 | H12 |
 *
 * 纪律：
 * - 只在工作树里临时改，跑完立刻按原始字节还原，并核对 SHA-256；
 * - 不修改依赖、lockfile、测试文件；
 * - 每次只改一处，避免变异互相掩盖。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = 'D:/Workspace/projects/weavespace';
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

const SUITE_124 = 'tests/suites/124-s11uif03b4r401-group-tabs.test.ts';
const SUITE_123 = 'tests/suites/123-s11uif03b4r3-recursive-workspace.test.ts';

const MUTATIONS = [
  {
    id: 'M1',
    title: '标签集合读全局实例表（= 读全局 tabs 当标签栏）',
    file: 'apps/shell/src/state/group-tabs.ts',
    from: '  for (const viewInstanceId of group.viewInstanceIds) {',
    to: '  for (const viewInstanceId of Object.keys(instances)) {',
    suites: [SUITE_124],
    target: 'H01',
  },
  {
    id: 'M2',
    title: '激活一个标签时把**所有**组的活动实例都改掉',
    file: 'apps/shell/src/state/workspace-view-groups.ts',
    from: `  return replaceGroup(groups, {
    ...group,
    viewInstanceIds,
    activeViewInstanceId: viewInstanceId,
    mode: mode ?? group.mode,
  });`,
    to: `  let mutated = groups;
  for (const other of Object.values(groups)) {
    mutated = replaceGroup(mutated, {
      ...other,
      viewInstanceIds: other.viewInstanceIds.includes(viewInstanceId)
        ? other.viewInstanceIds
        : [...other.viewInstanceIds, viewInstanceId],
      activeViewInstanceId: viewInstanceId,
      mode: mode ?? other.mode,
    });
  }
  return mutated;`,
    suites: [SUITE_124],
    target: 'H03',
  },
  {
    id: 'M3',
    title: '关闭单个视图时误调用整份文档关闭',
    file: 'apps/shell/src/state/close-view.ts',
    from: `    case 'close-instance': {
      const outcome = await deps.closeInstance(viewInstanceId);
      return { status: outcome.status, errorCode: outcome.errorCode, scope: 'instance' };
    }`,
    to: `    case 'close-instance': {
      const outcome = await deps.closeDocument(decision.docId, decision.lifecycle);
      return { status: outcome.status, errorCode: outcome.errorCode, scope: 'document' };
    }`,
    suites: [SUITE_124],
    target: 'H06 / H08',
  },
  {
    id: 'M4',
    title: 'Host 网络失败被当成成功（仍然删除标签）',
    file: 'apps/shell/src/state/view-instance-actions.ts',
    from: `      } catch {
        // 传输失败：状态一律不动，实例仍然拥有那个 View（下次还能再关）
        return { status: 'failed', errorCode: 'ERR_STORAGE_IO' };
      }`,
    to: `      } catch {
        outcome = { status: 'APPLIED' };
      }`,
    suites: [SUITE_124],
    target: 'H10',
  },
  {
    id: 'M5',
    title: '关掉活动标签后选错相邻标签（永远选第一个）',
    file: 'apps/shell/src/state/workspace-view-groups.ts',
    from: '      activeViewInstanceId = remaining[index] ?? remaining[index - 1] ?? null;',
    to: '      activeViewInstanceId = remaining[0] ?? null;',
    suites: [SUITE_124],
    target: 'H07',
  },
  {
    id: 'M6',
    title: '无实例的记录被顺手删除（忽略 keepRecord）',
    file: 'apps/shell/src/state/workspace-reducer.ts',
    from: `  const tabs =
    stillReferenced || keepRecord
      ? state.tabs
      : state.tabs.filter((tab) => tab.docId !== instance.docId);`,
    to: `  const tabs = stillReferenced
    ? state.tabs
    : state.tabs.filter((tab) => tab.docId !== instance.docId);`,
    suites: [SUITE_124],
    target: 'H12',
  },
  {
    id: 'M7',
    title: 'V1 组内成员关系判据失效（永远"可表达"）',
    file: 'apps/shell/src/state/layout-operations.ts',
    from: `export function legacyTabMembershipExpressible(state: WorkspaceState): boolean {
  for (const group of Object.values(state.viewGroups)) {
    if (group.viewInstanceIds.length > 1) return false;
  }
  return true;
}`,
    to: `export function legacyTabMembershipExpressible(state: WorkspaceState): boolean {
  return true;
}`,
    suites: [SUITE_124],
    target: 'H14',
  },
  {
    id: 'M8',
    title: '「已打开文档」隐藏掉没有视图的记录',
    file: 'apps/shell/src/state/group-tabs.ts',
    from: '  return state.tabs.map((tab) => {\n    const groups: string[] = [];',
    to: '  return state.tabs.filter((tab) => instancesOfDoc(state.viewInstances, tab.docId).length > 0).map((tab) => {\n    const groups: string[] = [];',
    suites: [SUITE_124],
    target: 'H12',
  },
  {
    id: 'M9',
    title: '活动标签判定改为"永远第一个"（活动标签来源错误）',
    file: 'apps/shell/src/state/group-tabs.ts',
    from: '      active: group.activeViewInstanceId === viewInstanceId,',
    to: '      active: rows.length === 0,',
    suites: [SUITE_124],
    target: 'H02 / H13',
  },
];

const env = {
  ...process.env,
  TEMP: 'C:/Users/Administrator/AppData/Local/Temp',
  TMP: 'C:/Users/Administrator/AppData/Local/Temp',
  TMPDIR: 'C:/Users/Administrator/AppData/Local/Temp',
};

const results = [];
for (const mutation of MUTATIONS) {
  const path = join(REPO, mutation.file);
  const original = readFileSync(path);
  const before = sha(original);
  const text = original.toString('utf8');
  /*
   * 行尾必须**按文件自己**的来：仓库里既有 LF 也有 CRLF（`workspace-reducer.ts`
   * 就是 CRLF）。直接拿 `\n` 拼锚点会在 CRLF 文件上匹配不到——第一次跑 M6 就是
   * 这么报 BROKEN-PROBE 的。
   */
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const from = mutation.from.replace(/\n/g, eol);
  const to = mutation.to.replace(/\n/g, eol);
  if (!text.includes(from)) {
    results.push({ id: mutation.id, status: 'BROKEN-PROBE', reason: '变异锚点未找到', eol });
    console.log(`${mutation.id} BROKEN-PROBE（锚点未找到，eol=${JSON.stringify(eol)}）`);
    continue;
  }

  writeFileSync(path, text.replace(from, to), 'utf8');
  let run;
  try {
    run = spawnSync(process.execPath, ['--test', ...mutation.suites], {
      cwd: REPO,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  } finally {
    writeFileSync(path, original);
  }
  const after = sha(readFileSync(path));
  const restored = before === after;

  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
  const failedTests = [...output.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  const bitten = failedTests.length > 0;
  results.push({
    id: mutation.id,
    title: mutation.title,
    file: mutation.file,
    target: mutation.target,
    expected: mutation.target,
    status: bitten ? 'BITTEN' : 'SURVIVED',
    failedTests,
    exitCode: run.status,
    shaBefore: before,
    shaAfter: after,
    restored,
  });
  console.log(
    `${mutation.id} ${bitten ? 'BITTEN' : 'SURVIVED'}  (期望 ${mutation.target})  ` +
      `failed=${failedTests.length}  restore=${restored ? 'byte-identical' : 'DIFF!'}`,
  );
  for (const name of failedTests.slice(0, 4)) console.log(`     - ${name}`);
}

const report = {
  run: 'ui-f03-b4-r4-01-mutations',
  at: new Date().toISOString(),
  results,
  bitten: results.filter((item) => item.status === 'BITTEN').length,
  survived: results.filter((item) => item.status === 'SURVIVED').length,
  broken: results.filter((item) => item.status === 'BROKEN-PROBE').length,
  allRestored: results.every((item) => item.restored !== false),
};
writeFileSync(join(HERE, 'mutations-b4r4-01.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(
  `\n=== 变异汇总 === BITTEN=${report.bitten} SURVIVED=${report.survived} BROKEN=${report.broken} ` +
    `restored=${report.allRestored ? 'all byte-identical' : 'SOME DIFF'}`,
);
process.exit(report.broken > 0 || !report.allRestored ? 1 : 0);
