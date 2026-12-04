/**
 * FS-IDENTITY-FIX-02A · 变异验证脚本
 *
 * 与 `mutations-fix01.mjs` 同一套判定纪律（那套纪律已经在 R1 复审里被验证过）：
 *
 * 1. **行为探针**必须让 `expectTests` 里的每个用例前缀都出现 `not ok`；
 * 2. **非零退出但零断言失败**（语法错误 / 导入失败 / 崩溃）→ `PROBE-ERROR`，不算咬住；
 * 3. **spawn 失败 / 超时** → `PROBE-ERROR`，脚本 exit 2；
 * 4. 每个探针跑完**立即从内存写回原字节**并校验 SHA-256，恢复失败 exit 2；
 * 5. 任一探针非 KILLED → 脚本 exit 1。
 *
 * 本轮的差异：探针可以作用在**两个文件**上（读取适配层 / Provider），所以每个
 * 探针自带 `file`，恢复与指纹也按文件分别记录。
 *
 * `P05` 特意标了 `expectSurvive`：它验证的是"若有人把 Provider 内部比较换回
 * 字符串文本比较，本轮测试能不能发现"。答案是不能——真实文件系统上无法制造
 * 两个身份碰撞的文件。把它跑出来并如实记录，比假装覆盖了更有价值。
 *
 * 用法：
 *   node tools/fs-identity/mutations-fix02a.mjs --dry-run
 *   node tools/fs-identity/mutations-fix02a.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const READER = 'packages/storage/exact-identity-reader.ts';
const PROVIDER = 'packages/storage/local-provider.ts';
const SUITE = 'tests/suites/140-fs-identity-provider-reader.test.ts';
/** R1 新增：D-2 与 Provider 路径读取的回归套件（P01b 用它证明 Provider 真的依赖适配层）。 */
const SUITE_R1 = 'tests/suites/141-fs-identity-d2-and-provider-reads.test.ts';
const OUT_DIR = join(repoRoot, 'docs', 'evidence', 'fs-identity-fix-02a-r1', 'logs');

const dryRun = process.argv.includes('--dry-run');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const MUTATIONS = [
  {
    id: 'P01',
    file: READER,
    kind: 'behavioral',
    summary: '路径身份读取改回默认（number）Stats',
    find: '    stats = await lstat(absPath, { bigint: true });',
    replace: '    stats = (await lstat(absPath)) as unknown as BigIntStats;',
    expectTests: ['E01-01'],
  },
  {
    /**
     * P01b：与 P01 **同一处**变异（把适配层的路径读取退回默认 number Stats），
     * 但期望由 **Provider 级**用例咬住。
     *
     * 为什么必须单列：P01 只能用 E01（直接调用适配层的用例）证明"读法被改坏了"；
     * 复审指出的问题是"适配层没进生产链"，那只测适配层是自证。P01b 让变异作用在
     * Provider 实际调用的同一个函数上，并要求 T1-03（原位回收必须成功）与
     * T2-02（外部顶替必须判 foreign）变红——这两条只有走真实 Provider 才会经过。
     */
    id: 'P01b',
    file: READER,
    kind: 'behavioral',
    suite: SUITE_R1,
    summary: 'Provider 实际路径读取（经适配层）退回默认 number Stats',
    find: '    stats = await lstat(absPath, { bigint: true });',
    replace: '    stats = (await lstat(absPath)) as unknown as BigIntStats;',
    expectTests: ['T1-03', 'T2-02'],
  },
  {
    id: 'P02',
    file: READER,
    kind: 'behavioral',
    summary: '句柄身份读取改回默认（number）Stats',
    find: '    stats = await handle.stat({ bigint: true });',
    replace: '    stats = (await handle.stat()) as unknown as BigIntStats;',
    expectTests: ['E02-01'],
  },
  {
    id: 'P03',
    file: READER,
    kind: 'behavioral',
    summary: '内部身份比较改成 Number 比较（碰撞对将被判成同一对象）',
    find: '  return left !== null && right !== null && left.dev === right.dev && left.ino === right.ino;',
    replace:
      '  return (\n' +
      '    left !== null &&\n' +
      '    right !== null &&\n' +
      '    Number(left.dev) === Number(right.dev) &&\n' +
      '    Number(left.ino) === Number(right.ino)\n' +
      '  );',
    expectTests: ['E06-02'],
  },
  {
    id: 'P04',
    file: PROVIDER,
    kind: 'behavioral',
    summary: '占位归属核验被绕过（观测到什么都判 owned）',
    find: '  return sameEntryIdentity(observed, reservation) ? { status: \'owned\' } : { status: \'foreign\' };',
    replace:
      '  void reservation;\n' +
      '  return sameEntryIdentity(observed, observed) ? { status: \'owned\' } : { status: \'owned\' };',
    expectTests: ['E07-01', 'E07-02'],
  },
  {
    id: 'P05',
    file: PROVIDER,
    kind: 'behavioral',
    summary: 'Provider 内部比较换回"历史兼容文本"比较（有损）',
    find: 'const sameEntryIdentity = sameExactIdentity;',
    replace:
      'const sameEntryIdentity = (left: EntryIdentity | null, right: EntryIdentity | null): boolean =>\n' +
      '  left !== null && right !== null && legacyIdentityText(left) === legacyIdentityText(right);',
    expectTests: [],
    // 真实文件系统上造不出"两个不同对象、身份文本相同"，因此本轮**预期存活**。
    // 这不是通过，而是被量化的判别力缺口（见报告 §5.3）。
    expectSurvive: true,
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

function failingTests(stdout) {
  const names = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^not ok \d+ - (.+)$/.exec(line.trim());
    if (m) names.push(m[1]);
  }
  return names;
}

function evaluate(mut, result) {
  if (result.spawnError) {
    return { verdict: 'PROBE-ERROR', reason: `无法启动探针：${result.spawnError}`, matched: [] };
  }
  if (result.timedOut) {
    return { verdict: 'PROBE-ERROR', reason: '探针超时（不得算作咬住）', matched: [] };
  }
  const names = failingTests(result.stdout);
  if (result.exitCode === 0) {
    return { verdict: 'SURVIVED', reason: '套件仍然全绿', matched: [] };
  }
  if (names.length === 0) {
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

/* ================================================================== */
/* self-test：只验证判定规则（不改文件、不跑套件）                       */
/* ================================================================== */

if (process.argv.includes('--self-test')) {
  const cases = [
    {
      name: '预期用例变红 → KILLED',
      mut: { expectTests: ['E01-01'] },
      result: { exitCode: 1, stdout: 'not ok 1 - E01-01 x\n', stderr: '' },
      want: 'KILLED',
    },
    {
      name: '语法/导入错误（非零退出但零断言失败）→ PROBE-ERROR',
      mut: { expectTests: ['E01-01'] },
      result: { exitCode: 1, stdout: 'SyntaxError: Unexpected token\n', stderr: '' },
      want: 'PROBE-ERROR',
    },
    {
      name: '只有无关用例变红 → SURVIVED',
      mut: { expectTests: ['E01-01'] },
      result: { exitCode: 1, stdout: 'not ok 3 - E08-01 x\n', stderr: '' },
      want: 'SURVIVED',
    },
    {
      name: 'spawn 失败 → PROBE-ERROR',
      mut: { expectTests: ['E01-01'] },
      result: { exitCode: -1, stdout: '', stderr: '', spawnError: 'spawn EINVAL' },
      want: 'PROBE-ERROR',
    },
    {
      name: '超时 → PROBE-ERROR',
      mut: { expectTests: ['E01-01'] },
      result: { exitCode: 1, stdout: 'not ok 1 - E01-01 x\n', stderr: '', timedOut: true },
      want: 'PROBE-ERROR',
    },
    {
      name: '全绿 → SURVIVED',
      mut: { expectTests: ['E01-01'] },
      result: { exitCode: 0, stdout: '# pass 19\n', stderr: '' },
      want: 'SURVIVED',
    },
  ];
  let failedCount = 0;
  for (const c of cases) {
    const got = evaluate(c.mut, c.result).verdict;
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

const baselines = new Map();
for (const file of [READER, PROVIDER]) {
  const buf = readFileSync(join(repoRoot, file));
  baselines.set(file, { buf, sha: sha256(buf), text: buf.toString('utf8') });
}

if (dryRun) {
  let ok = true;
  for (const mut of MUTATIONS) {
    const text = baselines.get(mut.file).text;
    const count = text.split(mut.find).length - 1;
    if (count !== 1) {
      ok = false;
      console.error(`[dry-run] ${mut.id} find 串在 ${mut.file} 出现 ${count} 次（必须恰好 1 次）：${JSON.stringify(mut.find)}`);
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

function restore(file) {
  const base = baselines.get(file);
  writeFileSync(join(repoRoot, file), base.buf);
  const after = sha256(readFileSync(join(repoRoot, file)));
  if (after !== base.sha) restoreFailed = true;
  return after;
}

try {
  for (const mut of MUTATIONS) {
    const base = baselines.get(mut.file);
    const count = base.text.split(mut.find).length - 1;
    if (count !== 1) throw new Error(`${mut.id}: find 串出现 ${count} 次，拒绝施加变异`);

    const mutated = base.text.replace(mut.find, mut.replace);
    writeFileSync(join(repoRoot, mut.file), Buffer.from(mutated, 'utf8'));

    let runResult;
    try {
      runResult = await run(process.execPath, [mut.suite ?? SUITE]);
    } finally {
      restore(mut.file);
    }
    const restoredSha = sha256(readFileSync(join(repoRoot, mut.file)));
    if (restoredSha !== base.sha) {
      throw new Error(`${mut.id}: 恢复后字节不一致（${restoredSha} != ${base.sha}）`);
    }

    const verdict = evaluate(mut, runResult);
    const failedNames = failingTests(runResult.stdout);
    const expected = mut.expectSurvive ? 'SURVIVED' : 'KILLED';
    const asExpected = verdict.verdict === expected;
    results.push({
      id: mut.id,
      file: mut.file,
      suite: mut.suite ?? SUITE,
      summary: mut.summary,
      expectTests: mut.expectTests,
      expectSurvive: Boolean(mut.expectSurvive),
      expectation: expected,
      verdict: verdict.verdict,
      verdictReason: verdict.reason,
      asExpected,
      matched: verdict.matched,
      exitCode: runResult.exitCode,
      durationMs: runResult.durationMs,
      failedCount: failedNames.length,
      failed: failedNames.slice(0, 12),
      restoredSha256: restoredSha,
    });

    console.log(
      `${mut.id} ${verdict.verdict.padEnd(11)} ${asExpected ? 'as-expected' : 'UNEXPECTED'} ` +
        `exit=${runResult.exitCode} (${runResult.durationMs}ms) restore=${restoredSha.slice(0, 12)}…  ${verdict.reason}`,
    );
    if (failedNames.length > 0) console.log(`    ↳ ${failedNames.slice(0, 4).join(' | ')}`);
  }
} finally {
  for (const file of [READER, PROVIDER]) {
    const base = baselines.get(file);
    writeFileSync(join(repoRoot, file), base.buf);
    if (sha256(readFileSync(join(repoRoot, file))) !== base.sha) {
      restoreFailed = true;
      console.error(`!!! 无法恢复 ${file}，请立即 git checkout ${file}`);
    }
  }
}

const killed = results.filter((r) => r.verdict === 'KILLED').length;
const expectedSurvive = results.filter((r) => r.expectSurvive).length;
const unexpected = results.filter((r) => !r.asExpected);
const probeErrors = results.filter((r) => r.verdict === 'PROBE-ERROR');

const payload = {
  generatedAt: new Date().toISOString(),
  suites: [SUITE, SUITE_R1],
  targets: results.reduce((acc, r) => {
    acc[r.file] = { sha256: baselines.get(r.file).sha, bytes: baselines.get(r.file).buf.length };
    return acc;
  }, {}),
  judgingRule: {
    behavioral:
      'exit !== 0 且 TAP 出现 not ok；且 expectTests 里每个前缀都命中；' +
      'spawn 失败 / 超时 / 非零退出但零断言失败 → PROBE-ERROR（不计入 killed）',
    expectSurvive:
      'P05 预期存活：它检验的是"能否发现内部比较退化为文本比较"，真实文件系统造不出碰撞，' +
      '按预期存活 = 缺口被量化；若它被咬住反而是测试增强了',
    exitPolicy: '任一探针未按预期 → exit 1；恢复失败或探针自身出错 → exit 2',
  },
  totals: {
    mutations: results.length,
    killed,
    expectedSurvive,
    unexpected: unexpected.length,
    probeErrors: probeErrors.length,
  },
  unexpectedIds: unexpected.map((r) => r.id),
  probeErrorIds: probeErrors.map((r) => r.id),
  results,
};

const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z');
mkdirSync(OUT_DIR, { recursive: true });
const outPath = join(OUT_DIR, `mutations-${stamp}.json`);
writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n');
console.log(`\n[mutations] wrote ${relative(repoRoot, outPath).replaceAll('\\', '/')}`);
console.log(
  `[mutations] killed ${killed}/${results.length}, expected-survivors ${expectedSurvive}, ` +
    `unexpected ${unexpected.length}${probeErrors.length ? `, probe-errors ${probeErrors.length}` : ''}`,
);
for (const file of [READER, PROVIDER]) {
  console.log(`[mutations] ${file} sha256=${baselines.get(file).sha}`);
}

if (restoreFailed) process.exitCode = 2;
else if (probeErrors.length > 0) process.exitCode = 2;
else if (unexpected.length > 0) process.exitCode = 1;
