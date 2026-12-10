/**
 * FS-IDENTITY-FIX-01 / FIX-01-R1 · 变异验证脚本
 *
 * 做什么：每次只对 `packages/storage/exact-identity.ts` 施加**一处**语义变异，
 * 跑一遍 Suite 139（或 tsc），记录判定结果，然后**从内存里把原字节写回**并校验 SHA-256。
 *
 * ## R1 修正了什么（对应任务书 §D）
 *
 * 1. **类型探针的判别规则**：过去只要 `tsc` 非零退出且出现任意 `error TSxxxx` 就算
 *    "咬住"。这会把"无关模块内部编译错误"当成成功。现在类型探针必须出现
 *    **预期的反向类型断言失败**——即 `tests/types/exact-identity.typecheck.ts` 里的
 *    `TS2578: Unused '@ts-expect-error' directive`。只有 TS2578 才算数。
 * 2. **类型探针存活必须让脚本非零退出**：过去只统计 behavioral 的存活，类型探针
 *    存活了脚本照样 exit 0。
 * 3. **非预期错误不得算行为探针成功**：spawn 失败、超时、进程非零退出但**没有任何
 *    断言失败**（典型是语法错误 / 导入失败），一律记 `PROBE-ERROR`，不计入 killed。
 * 4. **预期用例必须真的变红**：行为探针要求 `not ok` 名单里出现指定的用例前缀，
 *    避免"别的用例偶然红了"被当成本探针的判别力。
 *
 * 保留 M01–M07 的既有语义与结果口径；新增 M08（历史零值）、M09（分类自证）、
 * M10（长度闸门）三条只覆盖本轮边界，不追求数量。
 *
 * 用法：
 *   node tools/fs-identity/mutations-fix01.mjs
 *   node tools/fs-identity/mutations-fix01.mjs --dry-run   # 只校验 find 串唯一
 *
 * 退出码：0 = 全部 KILLED；1 = 有存活/未命中预期；2 = 探针自身出错或恢复失败。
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
const TYPE_TEST = join(repoRoot, 'tests', 'types', 'exact-identity.typecheck.ts');
const OUT_DIR = join(repoRoot, 'docs', 'evidence', 'fs-identity-fix-01-r1', 'logs');
/** 直接用 node 跑 tsc 的 JS 入口：Windows 上 execFile 起不了 `npx.cmd`（spawn EINVAL）。 */
const TSC = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');

const dryRun = process.argv.includes('--dry-run');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * 每个变异只改一处语义。
 * - `expectTests`：行为探针必须命中的用例编号前缀（全部命中才算 killed）。
 * - `expectTypeErrors`：类型探针必须命中的诊断（文件 + 错误码）。
 */
const MUTATIONS = [
  {
    id: 'M01',
    kind: 'behavioral',
    summary: 'encodeExactIdentity 把 ino 转成 Number 再格式化',
    find: '    view.ino.toString(10)',
    replace: '    String(Number(view.ino))',
    expectTests: ['C01-02'],
  },
  {
    id: 'M02',
    kind: 'behavioral',
    summary: 'encodeExactIdentity 把 dev 转成 Number 再格式化',
    find: '    view.dev.toString(10) +',
    replace: '    String(Number(view.dev)) +',
    expectTests: ['C01-05'],
  },
  {
    id: 'M03',
    kind: 'behavioral',
    summary: 'legacy-unsafe 不再短路，落到数值比较（相等即 match）',
    find: "  if (verified.kind === 'legacy-unsafe') return { kind: 'unprovable', reason: 'legacy-unsafe' };",
    replace: '  // MUTATION M03: legacy-unsafe 不再短路',
    expectTests: ['C05-05'],
  },
  {
    id: 'M04',
    kind: 'behavioral',
    summary: '把 current-identity-unusable 的 unprovable 折叠成 mismatch',
    find: "    return { kind: 'unprovable', reason: 'current-identity-unusable' };",
    replace: "    return { kind: 'mismatch', reason: 'legacy-differs' };",
    expectTests: ['C05-07'],
  },
  {
    id: 'M05',
    kind: 'behavioral',
    summary: '移除 64 位范围校验与零值校验',
    multi: [
      { find: '  if (value > MAX_IDENTITY_COMPONENT) {', replace: '  if (value > MAX_IDENTITY_COMPONENT && false) {' },
      { find: '  if (value === 0n) {', replace: '  if (value === 0n && false) {' },
    ],
    expectTests: ['C03-03', 'C03-04'],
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
          "  const value = typeof rawValue === 'number' ? BigInt(rawValue) : rawValue;",
      },
    ],
    expectTests: ['C03-06'],
  },
  {
    id: 'M07',
    kind: 'type-level',
    summary: '放宽 encodeExactIdentity 的参数类型，允许 number 进入（只应让 tsc 在类型测试上报 TS2578）',
    find: 'export function encodeExactIdentity(id: ExactEntryIdentity): string {',
    replace:
      'export function encodeExactIdentity(\n' +
      '  id: ExactEntryIdentity | { readonly dev: number | bigint; readonly ino: number | bigint },\n' +
      '): string {',
    expectTypeErrors: { file: 'tests/types/exact-identity.typecheck.ts', code: 'TS2578' },
  },
  {
    id: 'M08',
    kind: 'behavioral',
    summary: '不再拒绝历史零值分量（0:5 退化为 legacy-safe，可进入数值比较）',
    find: "  if (dev.value === 0n || ino.value === 0n) return invalid(raw, 'zero-component');",
    replace: '  // MUTATION M08: 零值分量不再拒绝',
    expectTests: ['C07-01'],
  },
  {
    id: 'M09',
    kind: 'behavioral',
    summary: '跳过匹配入口的分类自证（不再用 raw 复核 kind 与字段）',
    find: '  const verified = verifyRecord(record);',
    replace: '  const verified = record as ParsedIdentity;',
    expectTests: ['C08-01'],
  },
  {
    id: 'M10',
    kind: 'behavioral',
    summary: '移除 BigInt 之前的分量长度闸门',
    find: '  if (segment.length > MAX_DECIMAL_DIGITS) return { ok: false, reason: \'out-of-range\' };\n',
    replace: '',
    expectTests: ['C09-04'],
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
          const timedOut = Boolean(err && (err.killed === true || err.signal === 'SIGTERM'));
          done({
            exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
            timedOut,
            durationMs: Date.now() - startedAt,
          });
        },
      ).on('error', (err) => {
        // 起不来（EINVAL/ENOENT）绝不能算"探针成功"——单独记成 spawn-error
        done({
          exitCode: -1,
          stdout: '',
          stderr: String(err),
          timedOut: false,
          durationMs: Date.now() - startedAt,
          spawnError: String(err),
        });
      });
    } catch (err) {
      done({
        exitCode: -1,
        stdout: '',
        stderr: String(err),
        timedOut: false,
        durationMs: Date.now() - startedAt,
        spawnError: String(err),
      });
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

/** 抽取 tsc 诊断：`path(line,col): error TSxxxx: message`。 */
function typeDiagnostics(text, repoRootPath) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(raw.trim());
    if (!m) continue;
    const abs = m[1].replaceAll('\\', '/');
    const rel = abs.startsWith(repoRootPath) ? abs.slice(repoRootPath.length).replace(/^\/+/, '') : abs;
    out.push({ file: rel, code: m[4], message: m[5], line: Number(m[2]), raw: raw.trim() });
  }
  return out;
}

/**
 * 判定一个探针是否真的"咬住"。
 * 返回 { verdict: 'KILLED' | 'SURVIVED' | 'PROBE-ERROR', reason, matched, diagnostics }
 */
function evaluate(mut, result, repoRootPath) {
  if (result.spawnError) {
    return { verdict: 'PROBE-ERROR', reason: `无法启动探针：${result.spawnError}`, matched: [] };
  }
  if (result.timedOut) {
    return { verdict: 'PROBE-ERROR', reason: '探针超时（不得算作咬住）', matched: [] };
  }

  if (mut.kind === 'behavioral') {
    const names = failingTests(result.stdout);
    if (result.exitCode === 0) {
      return { verdict: 'SURVIVED', reason: '套件仍然全绿', matched: [] };
    }
    if (names.length === 0) {
      // 语法错误 / 导入失败 / 进程崩溃都长这样：非零退出，但没有一条断言失败
      return {
        verdict: 'PROBE-ERROR',
        reason: '进程非零退出但没有任何 TAP 断言失败（疑似语法/导入/崩溃，不得算作咬住）',
        matched: [],
      };
    }
    const matched = mut.expectTests.filter((prefix) => names.some((n) => n.startsWith(prefix)));
    if (matched.length !== mut.expectTests.length) {
      return {
        verdict: 'SURVIVED',
        reason: `预期的用例没有全部变红（命中 ${matched.join(',') || '无'}；实际 ${names.length} 条失败）`,
        matched,
      };
    }
    return { verdict: 'KILLED', reason: '预期用例全部变红', matched };
  }

  // 类型探针：必须有**预期的反向类型断言失败**，而不是任意编译错误
  const diags = typeDiagnostics(result.stdout + result.stderr, repoRootPath);
  const wantFile = mut.expectTypeErrors.file;
  const wantCode = mut.expectTypeErrors.code;
  const hit = diags.filter((d) => d.file === wantFile && d.code === wantCode);
  if (result.exitCode === 0) {
    return { verdict: 'SURVIVED', reason: 'tsc 仍然通过（类型闸门被绕过未被发现）', matched: [], diagnostics: diags };
  }
  if (hit.length === 0) {
    return {
      verdict: 'SURVIVED',
      reason:
        `tsc 失败但没有出现预期的 ${wantCode}@${wantFile}（` +
        `实际诊断 ${diags.length} 条：${diags.slice(0, 3).map((d) => `${d.code}@${d.file}`).join(', ') || '无'}）`,
      matched: [],
      diagnostics: diags,
    };
  }
  return {
    verdict: 'KILLED',
    reason: `命中预期的 ${wantCode}@${wantFile}（${hit.length} 条）`,
    matched: hit.map((d) => `${d.code}@${d.file}:${d.line}`),
    diagnostics: diags,
  };
}

/* ================================================================== */
/* self-test：只验证**判定规则**，不改文件、不跑套件                     */
/* ================================================================== */

if (process.argv.includes('--self-test')) {
  const cases = [
    {
      name: '行为探针：预期用例变红 → KILLED',
      mut: { kind: 'behavioral', expectTests: ['C07-01'] },
      result: { exitCode: 1, stdout: 'not ok 31 - C07-01 历史零值分量\n', stderr: '' },
      want: 'KILLED',
    },
    {
      name: '行为探针：语法/导入错误（非零退出但零断言失败）→ PROBE-ERROR',
      mut: { kind: 'behavioral', expectTests: ['C07-01'] },
      result: { exitCode: 1, stdout: 'SyntaxError: Unexpected token\n    at ...\n', stderr: '' },
      want: 'PROBE-ERROR',
    },
    {
      name: '行为探针：只有无关用例变红 → SURVIVED（判别力不归本探针）',
      mut: { kind: 'behavioral', expectTests: ['C07-01'] },
      result: { exitCode: 1, stdout: 'not ok 3 - C01-01 前提\n', stderr: '' },
      want: 'SURVIVED',
    },
    {
      name: '行为探针：spawn 失败 → PROBE-ERROR',
      mut: { kind: 'behavioral', expectTests: ['C07-01'] },
      result: { exitCode: -1, stdout: '', stderr: '', spawnError: 'spawn EINVAL' },
      want: 'PROBE-ERROR',
    },
    {
      name: '行为探针：超时 → PROBE-ERROR',
      mut: { kind: 'behavioral', expectTests: ['C07-01'] },
      result: { exitCode: 1, stdout: 'not ok 1 - C07-01 x\n', stderr: '', timedOut: true },
      want: 'PROBE-ERROR',
    },
    {
      name: '类型探针：命中类型测试文件的 TS2578 → KILLED',
      mut: { kind: 'type-level', expectTypeErrors: { file: 'tests/types/exact-identity.typecheck.ts', code: 'TS2578' } },
      result: {
        exitCode: 1,
        stdout: "tests/types/exact-identity.typecheck.ts(32,1): error TS2578: Unused '@ts-expect-error' directive.\n",
        stderr: '',
      },
      want: 'KILLED',
    },
    {
      name: '类型探针：只有无关模块的 TS2345 → SURVIVED（不得冒充成功）',
      mut: { kind: 'type-level', expectTypeErrors: { file: 'tests/types/exact-identity.typecheck.ts', code: 'TS2578' } },
      result: {
        exitCode: 1,
        stdout:
          'packages/storage/local-provider.ts(940,3): error TS2345: Argument of type X is not assignable.\n' +
          'apps/server/src/server.ts(12,1): error TS1005: expected ";".\n',
        stderr: '',
      },
      want: 'SURVIVED',
    },
    {
      name: '类型探针：tsc 仍然通过 → SURVIVED',
      mut: { kind: 'type-level', expectTypeErrors: { file: 'tests/types/exact-identity.typecheck.ts', code: 'TS2578' } },
      result: { exitCode: 0, stdout: '', stderr: '' },
      want: 'SURVIVED',
    },
  ];
  let failedCount = 0;
  const rootPosix = repoRoot.replaceAll('\\', '/');
  for (const c of cases) {
    const got = evaluate(c.mut, c.result, rootPosix).verdict;
    const ok = got === c.want;
    if (!ok) failedCount += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}  → got ${got}, want ${c.want}`);
  }
  console.log(`\n[self-test] ${cases.length - failedCount}/${cases.length} judging rules hold`);
  process.exit(failedCount === 0 ? 0 : 1);
}

/* ================================================================== */
/* dry-run：只校验 find 串唯一                                          */
/* ================================================================== */

const baseline = readFileSync(MODULE);
const baselineSha = sha256(baseline);
const baselineText = baseline.toString('utf8');
const repoRootPosix = repoRoot.replaceAll('\\', '/');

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

/* ================================================================== */
/* 正式运行                                                            */
/* ================================================================== */

const results = [];
let restoreFailed = false;
try {
  for (const mut of MUTATIONS) {
    const parts = mut.multi ?? [{ find: mut.find, replace: mut.replace }];
    let mutated = baselineText;
    for (const part of parts) {
      const count = mutated.split(part.find).length - 1;
      if (count !== 1) throw new Error(`${mut.id}: find 串出现 ${count} 次，拒绝施加变异`);
      mutated = mutated.replace(part.find, part.replace);
    }
    writeFileSync(MODULE, Buffer.from(mutated, 'utf8'));

    const runResult =
      mut.kind === 'behavioral'
        ? await run(process.execPath, [SUITE])
        : await run(process.execPath, [TSC, '-p', 'tsconfig.json']);

    // 立刻恢复并校验完整 SHA-256
    writeFileSync(MODULE, baseline);
    const restoredSha = sha256(readFileSync(MODULE));
    if (restoredSha !== baselineSha) {
      restoreFailed = true;
      throw new Error(`${mut.id}: 恢复后字节不一致（${restoredSha} != ${baselineSha}）`);
    }

    const verdict = evaluate(mut, runResult, repoRootPosix);
    const failedNames = mut.kind === 'behavioral' ? failingTests(runResult.stdout) : [];
    results.push({
      id: mut.id,
      kind: mut.kind,
      summary: mut.summary,
      expectTests: mut.expectTests ?? null,
      expectTypeErrors: mut.expectTypeErrors ?? null,
      verdict: verdict.verdict,
      verdictReason: verdict.reason,
      matched: verdict.matched,
      exitCode: runResult.exitCode,
      durationMs: runResult.durationMs,
      killed: verdict.verdict === 'KILLED',
      failedCount: failedNames.length,
      failed: failedNames.slice(0, 12),
      diagnostics: (verdict.diagnostics ?? []).slice(0, 12),
      restoredSha256: restoredSha,
    });

    console.log(
      `${mut.id} ${verdict.verdict.padEnd(11)} exit=${runResult.exitCode} ` +
        `(${runResult.durationMs}ms) restore=${restoredSha.slice(0, 12)}…  ${verdict.reason}`,
    );
    if (failedNames.length > 0) console.log(`    ↳ ${failedNames.slice(0, 4).join(' | ')}`);
  }
} finally {
  // 兜底：无论发生什么，都必须把原字节写回
  writeFileSync(MODULE, baseline);
  if (sha256(readFileSync(MODULE)) !== baselineSha) {
    restoreFailed = true;
    console.error('!!! 无法恢复原文件，请立即 git checkout packages/storage/exact-identity.ts');
  }
}

const behavioral = results.filter((r) => r.kind === 'behavioral');
const typeLevel = results.filter((r) => r.kind === 'type-level');
const notKilled = results.filter((r) => r.verdict !== 'KILLED');
const probeErrors = results.filter((r) => r.verdict === 'PROBE-ERROR');

const payload = {
  generatedAt: new Date().toISOString(),
  module: relative(repoRoot, MODULE).replaceAll('\\', '/'),
  moduleSha256: baselineSha,
  moduleBytes: baseline.length,
  suite: relative(repoRoot, SUITE).replaceAll('\\', '/'),
  typeTest: relative(repoRoot, TYPE_TEST).replaceAll('\\', '/'),
  judgingRule: {
    behavioral:
      'exit !== 0 且 TAP 出现 not ok；且 expectTests 里每个前缀都命中；' +
      'spawn 失败 / 超时 / 非零退出但零断言失败 → PROBE-ERROR（不计入 killed）',
    typeLevel:
      'exit !== 0 且 tsc 诊断中必须出现 expectTypeErrors.file 的 expectTypeErrors.code（TS2578）；' +
      '只有无关错误 → 判未咬住',
    exitPolicy: '任一探针非 KILLED → 脚本 exit 1；恢复失败或探针自身出错 → exit 2',
  },
  totals: {
    mutations: results.length,
    behavioral: behavioral.length,
    behavioralKilled: behavioral.filter((r) => r.killed).length,
    typeLevel: typeLevel.length,
    typeLevelKilled: typeLevel.filter((r) => r.killed).length,
    killed: results.filter((r) => r.killed).length,
    survived: notKilled.filter((r) => r.verdict === 'SURVIVED').length,
    probeErrors: probeErrors.length,
  },
  survivedIds: results.filter((r) => r.verdict === 'SURVIVED').map((r) => r.id),
  probeErrorIds: probeErrors.map((r) => r.id),
  results,
};

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z');
mkdirSync(OUT_DIR, { recursive: true });
const outPath = join(OUT_DIR, `mutations-${stamp}.json`);
writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
console.log(`\n[mutations] wrote ${relative(repoRoot, outPath).replaceAll('\\', '/')}`);
console.log(
  `[mutations] killed ${payload.totals.killed}/${payload.totals.mutations} ` +
    `(behavioral ${payload.totals.behavioralKilled}/${payload.totals.behavioral}, ` +
    `type-level ${payload.totals.typeLevelKilled}/${payload.totals.typeLevel})` +
    (notKilled.length ? `, not killed: ${notKilled.map((r) => `${r.id}(${r.verdict})`).join(', ')}` : ''),
);
console.log(`[mutations] module sha256=${baselineSha}`);

// 任一探针没咬住 → 非零（类型探针同样算）
if (restoreFailed) {
  process.exitCode = 2;
} else if (probeErrors.length > 0) {
  process.exitCode = 2;
} else if (notKilled.length > 0) {
  process.exitCode = 1;
}
