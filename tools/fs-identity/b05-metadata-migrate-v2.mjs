/**
 * B05-v2：元数据迁移实验（A05 修正版）。
 *
 * v1 只统计 "响应里 metadataMigration 是否为 moved"，失败时也无法说明是哪一步不成立。
 * v2 把 Host 判定所依赖的**每一个中间事实**都记录下来，并在脚本内**独立复算**一遍
 * `server.ts:3019-3050` + `file-store.ts:1414-1470` 的判定链，逐条款比对：
 *
 *   1. setX / trash / setY 三次请求的状态码与错误码（并断言成功）；
 *   2. setX / setY 之后配置里**确实存在**对应记录（不是"以为写进去了"）；
 *   3. Host 候选集合（rootToken + isEntryUnder 两个条件分别有几位命中）；
 *   4. 每条候选的目标路径、目标磁盘身份、记录身份、是否相等；
 *   5. Store 四元组（projectId / rootToken / path / identity）是否命中；
 *   6. 去重是否把迁移记录丢掉；moved 计数；
 *   7. `metadataMigration` 的实际值 vs 脚本复算的预测值，以及 `'none'` 的具体来源。
 *
 * 另外提供 `setYRejected` 变体：故意让标注 Y 的请求被 409 拒绝，用来**证明** B-3
 * 分支（候选集合为空 → 'none'）真实存在。这是夹具验证，**不是**历史失败复现。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createShellServer } from '../../apps/server/src/server.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { serializeConfig } from '../../apps/server/src/store/config.ts';
import { rootTokenOf } from '../../packages/storage/path-safety.ts';
import { withSourceAnchor } from '../../tests/helpers/structure-intent.ts';
import { newRunId, sha256, writeJson } from './lib.mjs';

const OUT = 'docs/evidence/fs-identity-design-01/logs';
const iterations = Number(process.argv[2] ?? 50);
const runId = newRunId('b05v2');

const SOURCE = 'y.md';
const TARGET = 'x.md';
const PROJECT = 'project-a';
const OP = 'r1-op-0004';

/** Provider `identityOf` 的口径：默认 number Stats + 字符串拼接（即生产实现） */
const numberIdentity = (abs) => {
  const s = lstatSync(abs);
  return `${String(s.dev)}:${String(s.ino)}`;
};
const bigintIdentity = (abs) => {
  const s = lstatSync(abs, { bigint: true });
  return `${s.dev.toString(10)}:${s.ino.toString(10)}`;
};
const pathKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const under = (p, src) => p === src || p.startsWith(`${src}/`);

async function once(index, variant) {
  const base = await mkdtemp(path.join(tmpdir(), 'ws-b05v2-'));
  const storeDir = path.join(base, 'store');
  const rootA = path.join(base, 'project-a');
  await mkdir(storeDir, { recursive: true });
  await mkdir(rootA, { recursive: true });
  await writeFile(path.join(rootA, 'x.md'), '# X\n', 'utf8');
  await writeFile(path.join(rootA, 'y.md'), '# Y\n', 'utf8');

  const rootToken = rootTokenOf(rootA);
  await writeFile(
    path.join(storeDir, 'workspace.json'),
    serializeConfig({
      version: 4,
      commitSeq: 0,
      issuedIds: [PROJECT],
      revoked: [],
      projects: [
        {
          projectId: PROJECT,
          name: '项目 A',
          rootDir: rootA,
          canonicalRoot: realpathSync(rootA),
          rootToken,
          grantedAt: '2026-11-27T00:00:00.000Z',
          grantSource: 'os-dialog',
        },
      ],
      hidden: [],
      trash: [],
    }),
    'utf8',
  );

  let server = await createShellServer({ port: 0, managedStore: { dir: storeDir, picker: createFakePicker([]) } });
  let token = '';
  const api = async (p, init) => {
    const res = await fetch(`${server.url}${p}`, init);
    const text = await res.text();
    return { status: res.status, body: text === '' ? null : JSON.parse(text) };
  };
  const get = (p) => api(p, { headers: { 'x-ws-token': token } });
  const rawPost = (p, body) =>
    api(p, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ws-token': token, origin: server.url },
      body: JSON.stringify(body),
    });
  const STRUCTURE = new Set(['/api/files/rename', '/api/files/move']);
  const post = async (p, body) => {
    if (!STRUCTURE.has(p)) return rawPost(p, body);
    const withAnchor = await withSourceAnchor(body, (projectId, dir) =>
      get(`/api/tree?projectId=${encodeURIComponent(projectId)}${dir ? `&dir=${encodeURIComponent(dir)}` : ''}`),
    );
    return rawPost(p, withAnchor);
  };
  const tree = (dir = '') => get(`/api/tree?projectId=${PROJECT}${dir ? `&dir=${encodeURIComponent(dir)}` : ''}`);
  const config = async () => JSON.parse(await readFile(path.join(storeDir, 'workspace.json'), 'utf8'));

  try {
    token = (await api('/api/session-token')).body?.token ?? '';

    /* ① 标注 X */
    const anchors0 = (await tree()).body?.anchors ?? {};
    const setX = await post('/api/metadata/set', {
      projectId: PROJECT,
      path: 'x.md',
      alias: 'X 的历史',
      anchor: anchors0['x.md'],
    });
    const cfgAfterX = await config();
    const recordX = (cfgAfterX.metadata ?? []).find((r) => r.path === 'x.md');

    /* ② 回收 X */
    const trash = await post('/api/trash/entry', { projectId: PROJECT, path: 'x.md', opId: OP });

    /* ③ 标注 Y（变体：故意带一个格式合法但不匹配的锚，触发 409） */
    const anchors1 = (await tree()).body?.anchors ?? {};
    const bogusAnchor = variant === 'setYRejected' ? '0'.repeat(32) : anchors1['y.md'];
    const setY = await post('/api/metadata/set', {
      projectId: PROJECT,
      path: 'y.md',
      alias: 'Y 的标注',
      anchor: bogusAnchor,
    });
    const cfgBeforeMove = await config();
    const recordsYBeforeMove = (cfgBeforeMove.metadata ?? []).filter((r) => r.path === 'y.md');
    const recordY = recordsYBeforeMove[0];

    const yDiskBeforeMove = numberIdentity(path.join(rootA, 'y.md'));

    /* ④ 移动 Y → X 的路径 */
    const move = await post('/api/files/move', {
      projectId: PROJECT,
      sourcePath: 'y.md',
      targetParentDir: '',
      name: 'x.md',
    });

    /* ⑤ 复算 Host 的判定链 */
    /*
     * 关键：候选集合必须取自**移动前**的配置快照。
     * Host 是在磁盘已经移动、配置尚未迁移的那一刻算 candidates 的；
     * 用移动后的配置去过滤 `under(record.path, 'y.md')` 永远为空 ——
     * 那样"复算"必然预测 none，与响应矛盾（本脚本第一版就踩了这个坑）。
     */
    const cfgAfter = await config();
    const preMoveRecords = cfgBeforeMove.metadata ?? [];
    const allRecords = cfgAfter.metadata ?? [];
    const targetAbs = path.join(rootA, 'x.md');
    const targetExists = (() => {
      try {
        lstatSync(targetAbs);
        return true;
      } catch {
        return false;
      }
    })();
    const targetNumberIdentity = targetExists ? numberIdentity(targetAbs) : null;
    const targetBigintIdentity = targetExists ? bigintIdentity(targetAbs) : null;

    const underSource = preMoveRecords.filter((r) => under(r.path, SOURCE));
    const candidates = underSource.filter((r) => r.rootToken === rootToken);
    const rows = candidates.map((r) => {
      const to = r.path === SOURCE ? TARGET : `${TARGET}${r.path.slice(SOURCE.length)}`;
      const now = targetExists ? numberIdentity(path.join(rootA, ...to.split('/'))) : null;
      return {
        recordPath: r.path,
        recordIdentity: r.identity,
        // 记录里的身份是否等于目标对象的**精确** BigInt 身份（H01 在配置里的落点）
        recordIdentityIsExact: targetBigintIdentity !== null && r.identity === targetBigintIdentity,
        to,
        now,
        equal: now !== null && now === r.identity,
      };
    });
    const verified = rows.filter((r) => r.equal);

    const keyOf = (r) => `${PROJECT}\u0000${rootToken}\u0000${pathKey(r.path)}\u0000${r.identity}`;
    const kept = preMoveRecords.filter((r) => !candidates.includes(r));
    const keptKeys = new Set(kept.map(keyOf));
    const relocated = verified.map((r) => ({ ...r, key: `${PROJECT}\u0000${rootToken}\u0000${pathKey(r.to)}\u0000${r.recordIdentity}` }));
    const droppedByDedupe = relocated.filter((r) => keptKeys.has(r.key));
    const predictedMoved = relocated.length - droppedByDedupe.length;
    const predictedMigration = predictedMoved > 0 ? 'moved' : 'none';

    /* ⑥ 'none' 的完整来源判定（与生产实现逐条对应） */
    let noneSource = null;
    if (move.body?.metadataMigration === 'none') {
      if (candidates.length === 0) {
        noneSource = underSource.length === 0
          ? (allRecords.some((r) => r.path === SOURCE) ? 'candidates-empty:rootToken-mismatch' : 'candidates-empty:no-record-at-source-path')
          : 'candidates-empty:rootToken-mismatch';
      } else if (verified.length === 0) {
        noneSource = rows.every((r) => r.now === null) ? 'verified-empty:target-missing' : 'verified-empty:identity-mismatch';
      } else if (predictedMoved === 0) {
        noneSource = 'dedupe-removed-all';
      } else {
        noneSource = 'unknown:response-none-but-mirror-predicts-moved';
      }
    }

    const recordsAtTarget = allRecords.filter((r) => r.path === TARGET);

    return {
      index,
      variant,
      facts: {
        setX: { status: setX.status, errorCode: setX.body?.errorCode ?? null },
        trash: { status: trash.status, errorCode: trash.body?.errorCode ?? null },
        setY: { status: setY.status, errorCode: setY.body?.errorCode ?? null },
        move: { status: move.status, errorCode: move.body?.errorCode ?? null },
        recordXExists: recordX !== undefined,
        recordYExists: recordY !== undefined,
        recordYCountAtSource: recordsYBeforeMove.length,
        recordXIdentity: recordX?.identity ?? null,
        recordYIdentity: recordY?.identity ?? null,
        yDiskBeforeMove,
        recordYMatchesDiskBeforeMove: recordY?.identity === yDiskBeforeMove,
        targetNumberIdentity,
        targetBigintIdentity,
        recordYIdentityEqualsTarget: recordY?.identity === targetNumberIdentity,
        candidateCountUnderSource: underSource.length,
        candidateCountInRoot: candidates.length,
        rows,
        verifiedCount: verified.length,
        relocatedCount: relocated.length,
        droppedByDedupe: droppedByDedupe.length,
        predictedMigration,
        predictedMoved,
        actualMigration: move.body?.metadataMigration ?? null,
        actualMoved: move.body?.metadataMoved ?? null,
        mirrorAgrees: predictedMigration === (move.body?.metadataMigration ?? null),
        noneSource,
        aliasListAtTarget: recordsAtTarget.map((r) => r.alias ?? null),
        recordCountAtTarget: recordsAtTarget.length,
      },
    };
  } finally {
    await server.close().catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  }
}

const results = [];
for (let i = 0; i < iterations; i += 1) {
  results.push(await once(i, 'normal'));
}
for (let i = 0; i < 3; i += 1) {
  results.push(await once(1000 + i, 'setYRejected'));
}

const summarize = (list) => {
  const failures = list.filter(
    (r) =>
      r.facts.move.status !== 200 ||
      r.facts.actualMigration !== 'moved' ||
      r.facts.recordCountAtTarget !== 2 ||
      r.facts.mirrorAgrees === false,
  );
  return {
    iterations: list.length,
    failures: failures.length,
    mirrorDisagreements: list.filter((r) => r.facts.mirrorAgrees === false).length,
    allThreeRequestsOk: list.filter(
      (r) => r.facts.setX.status === 200 && r.facts.trash.status === 200 && r.facts.setY.status === 200,
    ).length,
    recordsReallyExist: list.filter((r) => r.facts.recordXExists && r.facts.recordYExists).length,
    noneObserved: list.filter((r) => r.facts.actualMigration === 'none').length,
    noneSources: [...new Set(list.map((r) => r.facts.noneSource).filter(Boolean))],
    // 迁移在"记录身份不是精确 ID"的前提下依然成立 —— H01 的落点
    verifiedOnInexactIdentity: list.filter((r) => r.facts.rows.some((x) => x.equal && !x.recordIdentityIsExact)).length,
    // 同一对象的 number 身份与 BigInt 身份不一致的次数（活业务路径上的精度损失）
    targetIdentityRounded: list.filter(
      (r) => r.facts.targetNumberIdentity !== null && r.facts.targetNumberIdentity !== r.facts.targetBigintIdentity,
    ).length,
  };
};

const report = {
  runId,
  createdAt: new Date().toISOString(),
  normal: summarize(results.filter((r) => r.variant === 'normal')),
  fixtureSetYRejected: summarize(results.filter((r) => r.variant === 'setYRejected')),
  results: results
    .filter((r) => r.facts.actualMigration !== 'moved' || r.index < 2 || r.variant !== 'normal')
    .slice(0, 8),
  noneSourcesEnumerated: [
    'candidates-empty:no-record-at-source-path —— 源路径根本没有记录（上游 setY 未成功）',
    'candidates-empty:rootToken-mismatch —— 有记录但根令牌不属于本项目',
    'verified-empty:target-missing —— 目标路径上已无对象',
    'verified-empty:identity-mismatch —— 目标对象身份 ≠ 记录身份',
    'dedupe-removed-all —— 已核验但四元组去重后一条不剩',
    'unknown:response-none-but-mirror-predicts-moved —— 复算与响应不一致（需要新的可观测性）',
  ],
  unverifiedSourcesInThisRun: [
    'no-managed-store —— managedFileStore 为 null 时初始值就是 none（本实验恒有 Store，未覆盖）',
    "'failed' 分支 —— provider 无 identityOf 或 commitMetadataRelocate 抛错（本实验未注入）",
  ],
  interpretation: {
    scope:
      'normal 变体是"未失败时的完整事实"；setYRejected 变体是**夹具验证**，证明 B-3 分支存在，' +
      '不得当作 Suite 103 历史失败的复现。',
    mirrorAgrees: '脚本独立复算的迁移判定与 Host 响应一致 —— 说明复算链与生产实现同构',
  },
  scriptSha256: sha256(await readFile(new URL(import.meta.url), 'utf8')),
};

await writeJson(path.join(OUT, `${runId}.json`), report);
console.log(
  JSON.stringify(
    {
      runId,
      normal: report.normal,
      fixtureSetYRejected: report.fixtureSetYRejected,
      firstNormal: results.find((r) => r.variant === 'normal')?.facts,
      fixture: results.find((r) => r.variant === 'setYRejected')?.facts,
    },
    null,
    1,
  ),
);
