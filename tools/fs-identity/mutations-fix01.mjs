/**
 * FS-IDENTITY-FIX-01 · 变异验证脚本
 *
 * 做什么：每次只对 `packages/storage/exact-identity.ts` 施加**一处**语义变异，
 * 跑一遍 Suite 139，记录哪些用例变红，然后**从内存里把原字节写回**并校验 SHA-256。
 *
 * 三条纪律（对应任务书 §9）：
 * 1. 只对**实际存在**的纯函数变异。本模块没有 fs，所以"移除 bigint 读取"这种
 *    探针在这里根本不存在，不能拿来充数；
 * 2. 编译失败 / 导入失败**不算**行为探针成功 —— 行为探针必须让进程以 exit 1 退出
 *    且至少有一条 `not ok`。类型级探针单独标 `kind: 'type-level'`，只证明类型闸门；
 * 3. 恢复后必须逐字节一致，否则脚本自己失败。不允许"跑完发现文件被改坏了"。
 *
 * 用法：
 *   node tools/fs-identity/mutations-fix01.mjs
 *   node tools/fs-identity/mutations-fix01.mjs --dry-run   # 只校验 find 串唯一，不改文件
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const MODULE = join(repoRoot, 'packages', 'storage', 'exact-identity.ts');
const SUITE = join(repoRoot, 'tests', 'suites', '139-fs-identity-exact.test.ts');
const OUT_DIR = join(repoRoot, 'docs', 'evidence', 'fs-identity-fix-01', 'logs');
/** 直接用 node 跑 tsc 的 JS 入口：Windows 上 execFile 起不了 `npx.cmd`（spawn EINVAL）。 */
const TSC = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');

const dryRun = process.argv.includes('--dry-run');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * 每个变异只改一处语义。
 * `expect` 说明"这一处被改坏时，哪一类用例必须变红"——用于事后核对判别力是否真的来自那里。
 */
const MUTATIONS = [
  {
    id: 'M01',
    kind: 'behavioral',
    summary: 'encodeExactIdentity 把 ino 转成 Number 再格式化',
    find: '    view.ino.toString(10)',
    replace: '    String(Number(view.ino))',
    expect: ['C01-02 生产编码：2^53 与 2^53+1 得到不同字符串'],
  },
  {
    id: 'M02',
    kind: 'behavioral',
    summary: 'encodeExactIdentity 把 dev 转成 Number 再格式化',
    find: '    view.dev.toString(10) +',
    replace: '    String(Number(view.dev)) +',
    expect: ['C01-05 生产编码：dev 维度同样不能经过 Number'],
  },
  {
    id: 'M03',
    kind: 'behavioral',
    summary: 'legacy-unsafe 不再短路，落到数值比较（相等即 match）',
    find: "  if (record.kind === 'legacy-unsafe') return { kind: 'unprovable', reason: 'legacy-unsafe' };",
    replace: '  // MUTATION M03: legacy-unsafe 不再短路',
    expect: ['C05-05 unsafe 值与当前精确值逐字相同，依然 unprovable'],
  },
  {
    id: 'M04',
    kind: 'behavioral',
    summary: '把 current-identity-unusable 的 unprovable 折叠成 mismatch',
    find: "    return { kind: 'unprovable', reason: 'current-identity-unusable' };",
    replace: "    return { kind: 'mismatch', reason: 'legacy-differs' };",
    expect: ['C05-07 无效记录 / 不可用的当前身份 → unprovable（不是 mismatch）'],
  },
  {
    id: 'M05',
    kind: 'behavioral',
    summary: '移除 64 位范围校验与零值校验',
    multi: [
      { find: '  if (value > MAX_IDENTITY_COMPONENT) {', replace: '  if (value > MAX_IDENTITY_COMPONENT && false) {' },
      { find: '  if (value === 0n) {', replace: '  if (value === 0n && false) {' },
    ],
    expect: ['C03-03 2^64 越界必须被拒绝', 'C03-04 0 分量不具备可用资格'],
  },
  {
    id: 'M06',
    kind: 'behavioral',
    summary: '允许 number 被自动转换成 bigint',
    multi: [
      {
        find: "function checkComponent(label: 'dev' | 'ino', value: unknown): bigint {",
        replace:
          "function checkComponent(label: 'dev' | 'ino', rawValue: unknown): bigint {\n" +
          '  const value = typeof rawValue === \'number\' ? BigInt(rawValue) : rawValue;',
      },
    ],
    expect: ['C03-06 非 bigint 一律拒绝', 'C05-07 运行时塞进来的 number 必须是 unprovable'],
  },
  {
    id: 'M07',
    kind: 'type-level',
    summary: '放宽 encodeExactIdentity 的参数类型，允许 number 进入（只应让 tsc 失败）',
    find: 'export function encodeExactIdentity(id: ExactEntryIdentity): string {',
    replace:
      'export function encodeExactIdentity(\n' +
      '  id: ExactEntryIdentity | { readonly dev: number | bigint; readonly ino: number | bigint },\n' +
      '): string {',
    expect: ['tsc 在 tests/types/exact-identity.typecheck.ts 报"未使用的 @ts-expect-error"'],
  },
];

function run(cmd, args, timeout = 300_000) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      execFile(
        cmd,
        args,
        { cwd: repoRoot, timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
        (err, stdout, stderr) => {
          done({
            exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            durationMs: Date.now() - startedAt,
          });
        },
      ).on('error', (err) => {
        // 起不来（EINVAL/ENOENT）绝不能算"探针成功"——单独记成 spawn-error
        done({ exitCode: -1, stdout: '', stderr: String(err), durationMs: Date.now() - startedAt, spawnError: String(err) });
      });
    } catch (err) {
      done({ exitCode: -1, stdout: '', stderr: String(err), durationMs: Date.now() - startedAt, spawnError: String(err) });
    }
  });
}

/** 从 TAP 输出里抽取失败的用例名。 */
function failingTests(stdout) {
  const names = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^not ok \d+ - (.+)$/.exec(line.trim());
    if (m) names.push(m[1]);
  }
  return names;
}

const baseline = readFileSync(MODULE);
const baselineSha = sha256(baseline);
const baselineText = baseline.toString('utf8');

if (dryRun) {
  let ok = true;
  for (const mut of MUTATIONS) {
    const parts = mut.multi ?? [{ find: mut.find, replace: mut.replace }];
    for (const part of parts) {
      const count = baselineText.split(part.find).length - 1;
      if (count !== 1) {
        ok = false;
        console.error(`[dry-run] ${mut.id} find 串出现 ${count} 次（必须恰好 1 次）：${JSON.stringify(part.find)}`);
      }
    }
  }
  console.log(`[dry-run] ${MUTATIONS.length} mutations, find-strings unique: ${ok}`);
  process.exit(ok ? 0 : 1);
}

const results = [];
try {
  for (const mut of MUTATIONS) {
    const parts = mut.multi ?? [{ find: mut.find, replace: mut.replace }];
    let mutated = baselineText;
    for (const part of parts) {
      const count = mutated.split(part.find).length - 1;
      if (count !== 1) throw new Error(`${mut.id}: find 串出现 ${count} 次，拒绝施加变异`);
      mutated = mutated.replace(part.find, part.replace);
    }
    const mutatedBuf = Buffer.from(mutated, 'utf8');
    writeFileSync(MODULE, mutatedBuf);

    let runResult;
    let failed = [];
    if (mut.kind === 'behavioral') {
      runResult = await run(process.execPath, [SUITE]);
      failed = failingTests(runResult.stdout);
    } else {
      runResult = await run(process.execPath, [TSC, '-p', 'tsconfig.json']);
      failed = (runResult.stdout + runResult.stderr)
        .split(/\r?\n/)
        .filter((line) => /error TS\d+/.test(line))
        .map((line) => line.trim());
    }

    // 立刻恢复并校验
    writeFileSync(MODULE, baseline);
    const restoredSha = sha256(readFileSync(MODULE));
    if (restoredSha !== baselineSha) {
      throw new Error(`${mut.id}: 恢复后字节不一致（${restoredSha} != ${baselineSha}）`);
    }

    // 起不来 ≠ 咬住了：spawnError 单独标记并强制判为未杀死
    if (runResult.spawnError) {
      results.push({
        id: mut.id,
        kind: mut.kind,
        summary: mut.summary,
        expect: mut.expect,
        exitCode: runResult.exitCode,
        durationMs: runResult.durationMs,
        killed: false,
        spawnError: runResult.spawnError,
        failedCount: 0,
        failed: [],
        restoredSha256: restoredSha,
      });
      console.error(`${mut.id} PROBE-ERROR 无法启动探针：${runResult.spawnError}`);
      continue;
    }

    const killed = runResult.exitCode !== 0 && failed.length > 0;
    results.push({
      id: mut.id,
      kind: mut.kind,
      summary: mut.summary,
      expect: mut.expect,
      exitCode: runResult.exitCode,
      durationMs: runResult.durationMs,
      killed,
      failedCount: failed.length,
      failed: failed.slice(0, 12),
      restoredSha256: restoredSha,
    });
    console.log(
      `${mut.id} ${killed ? 'KILLED ' : 'SURVIVED'} exit=${runResult.exitCode} failed=${failed.length} ` +
        `(${runResult.durationMs}ms) restore=${restoredSha.slice(0, 12)}…`,
    );
    if (failed.length > 0) console.log(`    ↳ ${failed.slice(0, 4).join(' | ')}`);
  }
} finally {
  // 兜底：无论发生什么，都必须把原字节写回
  writeFileSync(MODULE, baseline);
  if (sha256(readFileSync(MODULE)) !== baselineSha) {
    console.error('!!! 无法恢复原文件，请立即 git checkout packages/storage/exact-identity.ts');
    process.exitCode = 2;
  }
}

const behavioral = results.filter((r) => r.kind === 'behavioral');
const survived = behavioral.filter((r) => !r.killed);
const payload = {
  generatedAt: new Date().toISOString(),
  module: relative(repoRoot, MODULE).replaceAll('\\', '/'),
  moduleSha256: baselineSha,
  moduleBytes: baseline.length,
  suite: relative(repoRoot, SUITE).replaceAll('\\', '/'),
  totals: {
    mutations: results.length,
    behavioral: behavioral.length,
    behavioralKilled: behavioral.length - survived.length,
    behavioralSurvived: survived.length,
  },
  survivedIds: survived.map((r) => r.id),
  results,
};

if (!dryRun) {
  const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z');
  mkdirSync(OUT_DIR, { recursive: true });
  const outPath = join(OUT_DIR, `mutations-${stamp}.json`);
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
  console.log(`\n[mutations] wrote ${relative(repoRoot, outPath).replaceAll('\\', '/')}`);
  console.log(
    `[mutations] behavioral killed ${payload.totals.behavioralKilled}/${payload.totals.behavioral}` +
      (survived.length ? `, survived: ${survived.map((r) => r.id).join(', ')}` : ''),
  );
  console.log(`[mutations] module sha256=${baselineSha}`);
}

// 有存活的行为探针 → 退出码 1（判别力不足必须让流水线失败，而不是打印一行字）
if (survived.length > 0) process.exitCode = 1;
