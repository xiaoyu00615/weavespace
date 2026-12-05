/**
 * FS-IDENTITY-FIX-02A：无损身份读取适配层 + Provider 内部核验接线。
 *
 * 本套件只做一件事：**证明"无损"这件事真的发生在生产路径上**。
 * 与 Suite 139 的分工：139 测的是纯函数（`exact-identity.ts`，零 I/O），
 * 140 测的是"真实磁盘 → 适配层 → Provider 内部比较"这一整条链。
 *
 * 覆盖（对应任务书 E01–E07）：
 * - E01 真实路径读取：适配层 / `lstat({bigint:true})` / `encodeExactIdentity` 三方一致；
 * - E02 真实句柄读取：句柄与路径同一对象；句柄打开期间路径被替换后两者分离；
 * - E03 真实同卷移动：对象连续时身份保持；
 * - E04 真实原子替换：替换语义（新对象）与提交侧精确 wsid1 证据；
 * - E05 读不到身份：不存在的四种形态 / 不可用身份 / 权限与 IO 分类，
 *       且**失败结果里没有任何身份字段**（不伪造）；
 * - E06 确定性精度碰撞：先证明旧 Number 表示确实合并，再证明精确比较能区分；
 * - E07 占位外部替换：拒绝、外部对象原样保留、不虚报成功。
 *
 * 纪律：本套件**不修改**任何生产文件的默认行为；外部替换一律用真删真建；
 * 不把构造出来的数学碰撞冒充成"真实文件系统上发生了碰撞"——E06 的注释会写清
 * 哪一段是构造、哪一段是实测。
 */
import assert from 'node:assert/strict';
import { existsSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  encodeExactIdentity,
  parseStoredIdentity,
} from '../../packages/storage/exact-identity.ts';
import {
  classifyIdentityReadFailure,
  identityFromStats,
  legacyIdentityText,
  nlinkAsNumber,
  readHandleIdentity,
  readPathIdentity,
  sameExactIdentity,
  sizeAsNumber,
} from '../../packages/storage/exact-identity-reader.ts';
import {
  createLocalProvider,
  type StorageFaultHooks,
  type StorageProvider,
} from '../../packages/storage/index.ts';

const TRASH_DIR = '.weavespace';
const OP = 'op-02a-reader-0001';

interface Ctx {
  readonly base: string;
  readonly root: string;
  /** 项目根之外的同卷目录：所有"外部对象"都放这里，便于断言字节未变。 */
  readonly outside: string;
  readonly provider: StorageProvider;
  /** 在"排他占位已建立、最终归属复核尚未执行"时执行一次。 */
  onAfterReserve(fn: (() => void) | null): void;
  payloadPath(opId?: string): string;
}

async function withProvider(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'ws-02a-reader-'));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, 'a.md'), '# a.md\n', 'utf8');

  let hook: (() => void) | null = null;
  const faults: StorageFaultHooks = {
    afterMoveReserve: () => {
      hook?.();
    },
  };
  const provider = createLocalProvider({ rootDir: root, providerId: 'local:02a', faults });

  try {
    await fn({
      base,
      root,
      outside,
      provider,
      onAfterReserve(next) {
        hook = next;
      },
      payloadPath: (opId = OP) => join(root, TRASH_DIR, 'trash', opId, 'payload'),
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

/** 只用于验证"不可用身份"分支的最小 Stats 替身：适配层只读 dev/ino。 */
function statsWith(dev: bigint, ino: bigint): BigIntStats {
  return { dev, ino } as unknown as BigIntStats;
}

/* ================================================================== */
/* E01 · 真实路径读取                                                  */
/* ================================================================== */

test('E01-01 真实文件：适配层身份 === lstat({bigint:true}) === encodeExactIdentity 的来源', async () => {
  await withProvider(async (h) => {
    const abs = join(h.root, 'a.md');
    const raw = await h.provider.read('a.md');
    assert.equal(raw.content, '# a.md\n');

    const read = await readPathIdentity(abs);
    assert.equal(read.ok, true, `读取必须成功：${read.ok ? 'ok' : read.reason}`);
    if (!read.ok) return;

    // 三方一致：适配层返回的就是这次 bigint 读取的字段，没有经过任何转换
    assert.equal(typeof read.identity.dev, 'bigint');
    assert.equal(typeof read.identity.ino, 'bigint');
    assert.equal(read.identity.dev, read.stats.dev);
    assert.equal(read.identity.ino, read.stats.ino);

    // 编码 → 解析 往返，且分类是 exact
    const encoded = encodeExactIdentity(read.identity);
    assert.ok(encoded.startsWith('wsid1:'), `编码必须带版本前缀：${encoded}`);
    const parsed = parseStoredIdentity(encoded);
    assert.equal(parsed.kind, 'exact');

    // 非零、无符号（本阶段的可用性约束）
    assert.ok(read.identity.dev > 0n);
    assert.ok(read.identity.ino > 0n);
  });
});

test('E01-02 目录同样能读身份，且身份是目录自身（不是其内容）', async () => {
  await withProvider(async (h) => {
    await mkdir(join(h.root, 'sub'));
    const dirRead = await readPathIdentity(join(h.root, 'sub'));
    const fileRead = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(dirRead.ok, true);
    assert.equal(fileRead.ok, true);
    if (!dirRead.ok || !fileRead.ok) return;
    assert.equal(sameExactIdentity(dirRead.identity, fileRead.identity), false, '目录与文件是两个对象');
  });
});

test('E01-03 不跟随链接：链接的身份是链接自身，不等于目标身份', async () => {
  await withProvider(async (h) => {
    const link = join(h.root, 'link-to-a');
    await symlink('a.md', link, 'file');

    const linkRead = await readPathIdentity(link);
    const targetRead = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(linkRead.ok, true);
    assert.equal(targetRead.ok, true);
    if (!linkRead.ok || !targetRead.ok) return;

    // 与 lstat 语义一致：读到的是链接这一项本身
    assert.equal(sameExactIdentity(linkRead.identity, targetRead.identity), false);
    assert.equal(linkRead.stats.isSymbolicLink(), true);
    // 而 provider 的 entryFacts 也仍然报 link（本轮没有改变链接语义）
    const facts = await h.provider.entryFacts!('link-to-a');
    assert.equal(facts.kind, 'link');
  });
});

/* ================================================================== */
/* E02 · 真实句柄读取                                                  */
/* ================================================================== */

test('E02-01 同一对象：句柄身份与路径身份完全一致', async () => {
  await withProvider(async (h) => {
    const abs = join(h.root, 'a.md');
    const pathRead = await readPathIdentity(abs);
    const handle = await open(abs, 'r');
    try {
      const handleRead = await readHandleIdentity(handle);
      assert.equal(pathRead.ok, true);
      assert.equal(handleRead.ok, true);
      if (!pathRead.ok || !handleRead.ok) return;
      assert.equal(sameExactIdentity(pathRead.identity, handleRead.identity), true);
      assert.equal(handleRead.identity.ino, pathRead.identity.ino);
    } finally {
      await handle.close();
    }
  });
});

test('E02-02 句柄打开期间路径被替换：句柄仍指向原对象，路径指向新对象', async (t) => {
  await withProvider(async (h) => {
    const abs = join(h.root, 'a.md');
    const original = await readPathIdentity(abs);
    assert.equal(original.ok, true);
    if (!original.ok) return;

    const handle = await open(abs, 'r');
    try {
      // Windows 上 Node 默认以 FILE_SHARE_DELETE 打开，因此"开着句柄删名字"是允许的；
      // 若某个平台/文件系统不允许，如实记录限制，而不是把用例改写成永远通过。
      let replaced = true;
      try {
        await unlink(abs);
        await writeFile(abs, '# replaced\n', 'utf8');
      } catch (err) {
        replaced = false;
        t.diagnostic(`平台限制：无法在句柄打开期间替换同名文件（${(err as { code?: string }).code}）`);
      }

      const handleRead = await readHandleIdentity(handle);
      assert.equal(handleRead.ok, true);
      if (!handleRead.ok) return;

      if (replaced) {
        const nowPath = await readPathIdentity(abs);
        assert.equal(nowPath.ok, true);
        if (!nowPath.ok) return;
        // 句柄 → 仍是原对象；路径 → 已经是新对象
        assert.equal(sameExactIdentity(handleRead.identity, original.identity), true, '句柄必须仍绑定原对象');
        assert.equal(sameExactIdentity(handleRead.identity, nowPath.identity), false, '路径已指向新对象');
      } else {
        // 未替换成功时至少证明"句柄读到的就是打开前那个对象"
        assert.equal(sameExactIdentity(handleRead.identity, original.identity), true);
      }
    } finally {
      await handle.close();
    }
  });
});

/* ================================================================== */
/* E03 · 真实同卷移动                                                  */
/* ================================================================== */

test('E03 同卷 rename：对象连续时身份保持不变（内容相同不作为身份依据）', async () => {
  await withProvider(async (h) => {
    const from = join(h.root, 'a.md');
    const to = join(h.root, 'renamed.md');
    const before = await readPathIdentity(from);
    assert.equal(before.ok, true);
    if (!before.ok) return;

    await rename(from, to);

    const after = await readPathIdentity(to);
    assert.equal(after.ok, true);
    if (!after.ok) return;
    assert.equal(sameExactIdentity(before.identity, after.identity), true, 'rename 不改变对象身份');

    // 负向控制：另建一个内容完全相同的文件，身份必须不同 —— "内容相同"证明不了"对象相同"
    await writeFile(join(h.root, 'copy.md'), '# a.md\n', 'utf8');
    const copy = await readPathIdentity(join(h.root, 'copy.md'));
    assert.equal(copy.ok, true);
    if (!copy.ok) return;
    assert.equal(copy.stats.size, after.stats.size, '两个文件字节数相同');
    assert.equal(sameExactIdentity(copy.identity, after.identity), false, '内容相同 ≠ 同一对象');
  });
});

/* ================================================================== */
/* E04 · 真实原子替换（writeConditional 的既有语义）                     */
/* ================================================================== */

test('E04-01 覆盖保存用"临时文件 + rename"替换目录项：提交后的对象不是原来那个', async () => {
  await withProvider(async (h) => {
    const abs = join(h.root, 'a.md');
    const beforeRead = await readPathIdentity(abs);
    assert.equal(beforeRead.ok, true);
    if (!beforeRead.ok) return;

    const version = (await h.provider.read('a.md')).contentVersion;
    const saved = await h.provider.writeConditional('a.md', '# a.md v2\n', version);
    assert.equal(saved.status, 'COMMITTED');

    const afterRead = await readPathIdentity(abs);
    assert.equal(afterRead.ok, true);
    if (!afterRead.ok) return;

    // 替换语义：目录项现在指向**新对象**（不是原 inode 的原地改写）
    assert.equal(sameExactIdentity(beforeRead.identity, afterRead.identity), false);
    // 真正的"提交侧证据"是 rename 之前对临时文件的读取；这里至少证明
    // 提交后的目标对象与旧对象可区分，且提交结果里带规范精确身份文本
    assert.ok(
      'identity' in saved && typeof saved.identity === 'string',
      `提交结果必须带提交侧身份证据：${JSON.stringify(saved)}`,
    );
  });
});

test('E04-02 提交侧证据使用精确 wsid1，与 identityOf 逐字一致', async () => {
  await withProvider(async (h) => {
    const saved = await h.provider.writeConditional('new.md', '# new\n', null);
    assert.equal(saved.status, 'COMMITTED');
    const committed = (saved as { identity?: string }).identity;
    assert.equal(typeof committed, 'string', '必须带 identity');
    assert.equal(committed!.startsWith('wsid1:'), true);

    // 与 identityOf 的读数逐字一致：两者都是规范精确身份
    const live = await h.provider.identityOf!('new.md');
    assert.equal(committed, live);

    // 独立 BigInt 读取的精确编码必须一致
    const exact = await readPathIdentity(join(h.root, 'new.md'));
    assert.equal(exact.ok, true);
    if (!exact.ok) return;
    assert.equal(encodeExactIdentity(exact.identity), live);
  });
});

/* ================================================================== */
/* E05 · 读不到身份时不伪造                                            */
/* ================================================================== */

test('E05-01 不存在：只有 ENOENT/ENOTDIR 才被解释成 not-found', async () => {
  await withProvider(async (h) => {
    const missing = await readPathIdentity(join(h.root, 'nope.md'));
    assert.equal(missing.ok, false);
    if (missing.ok) return;
    assert.equal(missing.reason, 'not-found');
    assert.equal(missing.code, 'ENOENT');
    assert.equal('identity' in missing, false, '失败结果不得携带任何身份');

    // 父级是文件 → ENOTDIR，同样算"不存在"，但不允许被当成"对象存在但身份不明"
    const notDir = await readPathIdentity(join(h.root, 'a.md', 'child'));
    assert.equal(notDir.ok, false);
    if (notDir.ok) return;
    assert.equal(notDir.reason, 'not-found');
  });
});

test('E05-02 不可用身份：0 / 越界 / 非 bigint 一律拒绝，且不给出替代值', async () => {
  const cases: Array<{ readonly label: string; readonly dev: bigint; readonly ino: bigint }> = [
    { label: 'dev=0', dev: 0n, ino: 5n },
    { label: 'ino=0', dev: 5n, ino: 0n },
    { label: 'dev 越界', dev: 18446744073709551616n, ino: 5n },
    { label: 'ino 越界', dev: 5n, ino: 18446744073709551616n },
  ];
  for (const row of cases) {
    const read = identityFromStats(statsWith(row.dev, row.ino));
    assert.equal(read.ok, false, `${row.label} 必须被拒绝`);
    if (read.ok) continue;
    assert.equal(read.reason, 'unusable', `${row.label} 的失败原因`);
    assert.equal('identity' in read, false);
  }

  // 没带 { bigint: true } 的 Stats：不许"事后转一下"冒充无损
  const numbers = identityFromStats({ dev: 5, ino: 6 } as unknown as BigIntStats);
  assert.equal(numbers.ok, false);
  if (numbers.ok) return;
  assert.equal(numbers.reason, 'no-bigint-stats');
});

test('E05-03 IO 异常分类：权限错误绝不能被折叠成"不存在"', () => {
  const eperm = classifyIdentityReadFailure(Object.assign(new Error('x'), { code: 'EPERM' }));
  const eacces = classifyIdentityReadFailure(Object.assign(new Error('x'), { code: 'EACCES' }));
  const eio = classifyIdentityReadFailure(Object.assign(new Error('x'), { code: 'EIO' }));
  const ebusy = classifyIdentityReadFailure(Object.assign(new Error('x'), { code: 'EBUSY' }));
  const unknown = classifyIdentityReadFailure(new Error('no code'));
  const enoent = classifyIdentityReadFailure(Object.assign(new Error('x'), { code: 'ENOENT' }));

  assert.equal(eperm.ok, false);
  assert.equal(eacces.ok, false);
  assert.equal(eio.ok, false);
  assert.equal(ebusy.ok, false);
  assert.equal(unknown.ok, false);
  assert.equal(enoent.ok, false);
  if (eperm.ok || eacces.ok || eio.ok || ebusy.ok || unknown.ok || enoent.ok) return;

  assert.equal(eperm.reason, 'permission');
  assert.equal(eacces.reason, 'permission');
  assert.equal(eio.reason, 'io');
  assert.equal(ebusy.reason, 'io');
  assert.equal(unknown.reason, 'io');
  assert.equal(enoent.reason, 'not-found');
  // 每一条都没带身份
  for (const result of [eperm, eacces, eio, ebusy, unknown]) {
    assert.equal('identity' in result, false);
  }
});

test('E05-04 非身份字段的显式转换：超界返回 null，不静默截断（B05）', async () => {
  const small = { size: 7n, nlink: 1n } as unknown as BigIntStats;
  assert.equal(sizeAsNumber(small), 7);
  assert.equal(nlinkAsNumber(small), 1);

  const huge = { size: 9007199254740993n, nlink: 2n } as unknown as BigIntStats;
  assert.equal(sizeAsNumber(huge), null, '> 2^53-1 的 size 必须返回 null 而不是截断值');
  assert.equal(nlinkAsNumber(huge), 2);

  // 真实对象上：转换结果必须与 bigint 值一致（夹具文件都很小）
  await withProvider(async (h) => {
    const read = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(read.ok, true);
    if (!read.ok) return;
    assert.equal(sizeAsNumber(read.stats), Buffer.byteLength('# a.md\n'));
    assert.equal(nlinkAsNumber(read.stats), 1);
  });
});

/* ================================================================== */
/* E06 · 确定性精度碰撞（构造样本，不是真实文件碰撞）                     */
/* ================================================================== */

/**
 * 取一个"在双精度下与相邻整数合并"的偶数基值。
 *
 * 优先用真实文件的 ino 所在区域；若该区域还不到 ulp=2（本机某些卷的 ino 在
 * 2^53 以下），退到 2^53——那里一定相邻合并。**无论走哪条分支，本用例都会先
 * 断言碰撞前提成立**，不会把"其实没碰撞"的样本当成证据。
 */
function collisionBase(realIno: bigint): bigint {
  const even = realIno % 2n === 0n ? realIno : realIno - 1n;
  if (even >= 9007199254740992n && Number(even) === Number(even + 1n)) return even;
  return 9007199254740992n; // 2^53
}

test('E06-01 前提：两个不同的 64 位整数确实会被旧 Number 表示合并成同一个值', async () => {
  await withProvider(async (h) => {
    const read = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(read.ok, true);
    if (!read.ok) return;

    const a = collisionBase(read.identity.ino);
    const b = a + 1n;

    // 前提一：不是同一个整数
    assert.notEqual(a, b);
    // 前提二：Number 表示相同（这才是"碰撞"的定义，先证再断言）
    assert.equal(Number(a), Number(b), `构造对必须真的碰撞（a=${a}）`);
    // 前提三：旧实现的持久化文本也完全相同 —— 所以"字符串相等"当年什么都证明不了
    assert.equal(String(Number(a)), String(Number(b)));
    assert.equal(legacyIdentityText({ dev: read.identity.dev, ino: a }), legacyIdentityText({ dev: read.identity.dev, ino: b }));
  });
});

test('E06-02 生产比较入口用精确身份：碰撞对判为不同对象', async () => {
  await withProvider(async (h) => {
    const read = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(read.ok, true);
    if (!read.ok) return;

    const dev = read.identity.dev;
    const a = collisionBase(read.identity.ino);
    const b = a + 1n;

    // 先证明前提（与 E06-01 同一断言，确保这条用例单独跑也不会失去判别力）
    assert.equal(Number(a), Number(b));

    // 生产比较入口（Provider 内部占位归属用的就是它）
    assert.equal(sameExactIdentity({ dev, ino: a }, { dev, ino: b }), false);
    assert.equal(sameExactIdentity({ dev, ino: a }, { dev, ino: a }), true);

    // 规范编码同样保持可区分，且都能被解析回 exact
    const encA = encodeExactIdentity({ dev, ino: a });
    const encB = encodeExactIdentity({ dev, ino: b });
    assert.notEqual(encA, encB);
    assert.equal(parseStoredIdentity(encA).kind, 'exact');
    assert.equal(parseStoredIdentity(encB).kind, 'exact');

    // dev 维度：同一个 ino、不同的 dev，也必须可区分
    assert.equal(sameExactIdentity({ dev, ino: a }, { dev: dev + 1n, ino: a }), false);
  });
});

test('E06-03 真实对象的身份读取：本机 ino 量级如实记录（不据此断言平台性质）', async (t) => {
  await withProvider(async (h) => {
    const read = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(read.ok, true);
    if (!read.ok) return;
    // 只是诊断信息：不同卷的 ino 量级不同，不能写死成断言
    t.diagnostic(
      `real identity ino=${read.identity.ino} (>2^53 ? ${read.identity.ino > 9007199254740991n})`,
    );
    assert.ok(read.identity.ino > 0n);
    // 精确读取的意义与量级无关：适配层给出的就是 bigint 原值
    assert.equal(read.identity.ino.toString(), read.stats.ino.toString());
  });
});

/* ================================================================== */
/* E07 · 占位对象被外部替换                                            */
/* ================================================================== */

test('E07-01 占位被同名 0 字节外部文件替换 → 拒绝，外部对象原样保留', async () => {
  await withProvider(async (h) => {
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);

    let foreignIno = '';
    h.onAfterReserve(() => {
      const path = h.payloadPath();
      unlinkSync(path);
      writeFileSync(path, '', 'utf8'); // 同样是 0 字节：外观无法区分
      const after = lstatSync(path, { bigint: true });
      foreignIno = encodeExactIdentity({ dev: after.dev, ino: after.ino });
    });

    const res = await h.provider.trashEntry!(OP, 'a.md', sourceIdentity!);
    h.onAfterReserve(null);

    assert.equal(res.status, 'REJECTED', `必须拒绝：${JSON.stringify(res)}`);
    assert.equal(res.errorCode, 'ERR_ENTRY_EXISTS');

    const kept = lstatSync(h.payloadPath(), { bigint: true });
    assert.equal(kept.size, 0n);
    assert.equal(encodeExactIdentity({ dev: kept.dev, ino: kept.ino }), foreignIno, '外部对象必须原样保留');
    assert.equal(lstatSync(join(h.root, 'a.md')).isFile(), true, '源文件不得被移走');
  });
});

test('E07-02 占位被同字节数的外部文件替换 → 拒绝，内容不变，不虚报成功', async () => {
  await withProvider(async (h) => {
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);

    h.onAfterReserve(() => {
      const path = h.payloadPath();
      unlinkSync(path);
      writeFileSync(path, 'FOREIGN\n', 'utf8');
    });

    const res = await h.provider.trashEntry!(OP, 'a.md', sourceIdentity!);
    h.onAfterReserve(null);

    assert.equal(res.status, 'REJECTED');
    assert.notEqual(res.status, 'MOVED', '绝不能把替换对象当成自己的占位');
    assert.equal(lstatSync(h.payloadPath()).size, Buffer.byteLength('FOREIGN\n'));
    assert.equal(lstatSync(join(h.root, 'a.md')).isFile(), true);
  });
});

test('E07-03 占位被删除（名字空出）→ 重新占位一次并成功移动（精确比较不破坏正常路径）', async () => {
  await withProvider(async (h) => {
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);

    h.onAfterReserve(() => {
      unlinkSync(h.payloadPath());
    });

    const res = await h.provider.trashEntry!(OP, 'a.md', sourceIdentity!);
    h.onAfterReserve(null);

    assert.equal(res.status, 'MOVED', `必须成功：${res.status}/${res.errorCode ?? '-'}`);
    assert.equal(existsSync(join(h.root, 'a.md')), false, '源文件应已被移走');
    assert.equal(lstatSync(h.payloadPath()).isFile(), true);
  });
});

/* ================================================================== */
/* E08 · 对外身份出口使用规范 wsid1 精确身份                            */
/* ================================================================== */

test('E08-01 identityOf / entryFacts 返回规范 wsid1 精确身份', async () => {
  await withProvider(async (h) => {
    const exact = await readPathIdentity(join(h.root, 'a.md'));
    assert.equal(exact.ok, true);
    if (!exact.ok) return;

    const text = await h.provider.identityOf!('a.md');
    assert.equal(text, encodeExactIdentity(exact.identity));
    assert.equal(text!.startsWith('wsid1:'), true);
    assert.match(text!, /^wsid1:[0-9]+:[0-9]+$/);

    const facts = await h.provider.entryFacts!('a.md');
    assert.equal(facts.identity, text);
    assert.equal(facts.kind, 'file');
  });
});
