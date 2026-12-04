/**
 * FS-IDENTITY-FIX-02A-R1：独立复审两项收口的回归证据。
 *
 * ## 目标一：严格落实 D-2（不覆盖原始历史身份）
 *
 * 旧实现在 `.ws-internal` 里的目录身份与当前目录不一致时，会用"临时文件 + rename"
 * 把标记更新成新身份。功能上很友好（项目被复制后回收区仍然可用），但它**覆盖了
 * 唯一一份原始历史身份**，与 D-2「不自动升级、不覆盖、不删除原始历史身份」冲突。
 *
 * 本套件证明新行为：
 * - 真实把整个项目根复制一份（不是伪造 marker 字符串），副本上回收**安全停止**；
 * - 副本里的 `.ws-internal` **逐字节不变**、连临时文件都不留；
 * - `.weavespace` 整棵树**零写入**（用树指纹比较，而不只看标记这一个文件）；
 * - 已有的 payload / opId 目录原样保留（D-6：归属不明的对象保留并报告）；
 * - 原位正常使用**不受影响**（连续两次回收都成功，标记字节不变）。
 *
 * ## 目标二：Provider 路径读取的判别力
 *
 * 复审发现：`readPathIdentity` 当时只是"被测试直接调用的辅助函数"，Provider 内部
 * 仍然各自 `lstat(abs, { bigint: true })` —— 于是"Provider 路径读取已验证"这句话
 * 其实没有证据。本轮把 Provider 的 10 处路径读取全部改走该入口，并用三条证据钉住：
 *
 * 1. **结构闸门**：`local-provider.ts` 必须 import 并调用 `readPathIdentity`，
 *    且不得再出现内联的 `lstat(..., { bigint: true })`（防止回退成两套读法）；
 * 2. **行为证据**：外部对象被 `rename` 顶替占位时，必须判 `foreign` → `ERR_ENTRY_EXISTS`
 *    （而不是"读不到身份"的 `ERR_TRASH_UNAVAILABLE`，也不是 owned）；
 * 3. **变异证据**：`tools/fs-identity/mutations-fix02a.mjs` 的 P01b 把该入口变异成
 *    number Stats，本套件的原位用例必须变红（见测试与变异报告）。
 *
 * 第 1 条是**结构闸门，不是行为证明**——它只防"退回内联读法"，判别力由 P01b 提供。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  createLocalProvider,
  type StorageFaultHooks,
  type StorageProvider,
} from '../../packages/storage/index.ts';

const TRASH_DIR = '.weavespace';
const MARKER = '.ws-internal';

interface Ctx {
  readonly base: string;
  readonly root: string;
  readonly outside: string;
  readonly provider: StorageProvider;
  onAfterReserve(fn: (() => void) | null): void;
  payloadPath(opId: string): string;
  markerPath(root?: string): string;
}

async function withProvider(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'ws-02a-r1-'));
  const root = join(base, 'root');
  const outside = join(base, 'outside');
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, 'a.md'), '# a.md\n', 'utf8');
  await writeFile(join(root, 'b.md'), '# b.md\n', 'utf8');

  let hook: (() => void) | null = null;
  const faults: StorageFaultHooks = {
    afterMoveReserve: () => {
      hook?.();
    },
  };
  const provider = createLocalProvider({ rootDir: root, providerId: 'local:02a-r1', faults });

  try {
    await fn({
      base,
      root,
      outside,
      provider,
      onAfterReserve(next) {
        hook = next;
      },
      payloadPath: (opId) => join(root, TRASH_DIR, 'trash', opId, 'payload'),
      markerPath: (r = root) => join(r, TRASH_DIR, MARKER),
    });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

/** 精确文件对象身份：始终由 bigint Stats 生成，禁止经 Number。 */
function exactDevIno(absPath: string): string {
  const info = lstatSync(absPath, { bigint: true });
  return `${info.dev}:${info.ino}`;
}

/**
 * 完整目录树指纹：包含根目录、每个子目录/文件的精确对象身份与元数据；
 * 普通文件另含内容 SHA-256，符号链接记录链接自身身份与目标文本，不跟随目标。
 *
 * bigint Stats 避免大 dev/ino 经 Number 舍入；atime 刻意排除，因为只读遍历本身
 * 可能改变访问时间，而 mtime/ctime、对象身份与内容足以检测本任务关注的写入/替换。
 */
function treeFingerprint(rootAbs: string): string {
  const rows: string[] = [];
  const visit = (abs: string, rel: string): void => {
    const info = lstatSync(abs, { bigint: true });
    const kind = info.isDirectory()
      ? 'd'
      : info.isFile()
        ? 'f'
        : info.isSymbolicLink()
          ? 'l'
          : 'o';
    const metadata = [
      `dev=${info.dev}`,
      `ino=${info.ino}`,
      `mode=${info.mode}`,
      `nlink=${info.nlink}`,
      `size=${info.size}`,
      `mtimeNs=${info.mtimeNs}`,
      `ctimeNs=${info.ctimeNs}`,
    ].join(' ');
    if (info.isDirectory()) {
      rows.push(`${kind} ${rel} ${metadata}`);
      for (const name of readdirSync(abs).sort()) {
        const child = join(abs, name);
        const childRel = rel === '.' ? name : `${rel}/${name}`;
        visit(child, childRel);
      }
      return;
    }
    if (info.isFile()) {
      const digest = createHash('sha256').update(readFileSync(abs)).digest('hex');
      rows.push(`${kind} ${rel} ${metadata} sha256=${digest}`);
      return;
    }
    if (info.isSymbolicLink()) {
      rows.push(`${kind} ${rel} ${metadata} target=${JSON.stringify(readlinkSync(abs))}`);
      return;
    }
    rows.push(`${kind} ${rel} ${metadata}`);
  };
  visit(rootAbs, '.');
  return rows.join('\n');
}

/* ================================================================== */
/* 目标一 · D-2：真实项目根复制                                        */
/* ================================================================== */

test('T1-01 真实项目根复制：副本上回收安全停止，原标记逐字节不变', async () => {
  await withProvider(async (h) => {
    // 1) 在原根上建立回收区并真的回收一个文件（产生 marker + op 目录 + payload）
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);
    const first = await h.provider.trashEntry!('op-orig-0001', 'a.md', sourceIdentity!);
    assert.equal(first.status, 'MOVED', `夹具前提：原根必须能回收 ${first.status}/${first.errorCode ?? '-'}`);

    const originalMarkerBytes = readFileSync(h.markerPath());
    const originalMarkerIdentity = exactDevIno(h.markerPath());
    const originalPayloadBytes = readFileSync(h.payloadPath('op-orig-0001'));

    // 2) 真实复制整个项目根（含 .weavespace），不是伪造 marker 字符串
    const copyRoot = join(h.base, 'copy');
    await cp(h.root, copyRoot, { recursive: true });
    assert.notEqual(
      exactDevIno(join(copyRoot, TRASH_DIR)),
      exactDevIno(join(h.root, TRASH_DIR)),
      '夹具前提：复制出来的目录必须是**另一个**精确对象身份',
    );
    const copiedMarkerIdentityBefore = exactDevIno(h.markerPath(copyRoot));
    assert.notEqual(
      copiedMarkerIdentityBefore,
      originalMarkerIdentity,
      '夹具前提：复制出来的 marker 必须是另一个精确文件对象',
    );
    assert.deepEqual(readFileSync(h.markerPath(copyRoot)), originalMarkerBytes, '复制本身不改标记字节');

    // 3) 副本上再做一次回收：必须拒绝，且不碰任何既有对象
    const copyProvider = createLocalProvider({ rootDir: copyRoot, providerId: 'local:02a-r1-copy' });
    const copySource = await copyProvider.identityOf!('b.md');
    assert.ok(copySource);
    const res = await copyProvider.trashEntry!('op-copy-0001', 'b.md', copySource!);

    assert.equal(res.status, 'REJECTED', `副本必须安全停止：${res.status}/${res.errorCode ?? '-'}`);
    assert.equal(res.errorCode, 'ERR_TRASH_UNAVAILABLE');

    assert.deepEqual(
      readFileSync(h.markerPath(copyRoot)),
      originalMarkerBytes,
      'D-2：原始历史 identity 必须逐字节保留（不得被改写成副本目录的身份）',
    );
    assert.equal(
      exactDevIno(h.markerPath(copyRoot)),
      copiedMarkerIdentityBefore,
      'D-2：回收被拒后，副本 marker 的精确 dev:ino 必须与操作前完全一致',
    );
    assert.notEqual(
      lstatSync(h.markerPath(copyRoot)).ino,
      lstatSync(h.markerPath()).ino,
      '夹具对照：副本里的标记与原件是**不同** inode（内容相同是复制的产物，不是重写）',
    );
    assert.equal(readFileSync(join(copyRoot, 'b.md'), 'utf8'), '# b.md\n', '源文件不得被移动');
    assert.equal(
      readFileSync(h.payloadPath('op-orig-0001').replace(h.root, copyRoot), 'utf8'),
      originalPayloadBytes.toString('utf8'),
      'D-6：复制过来的 orphan payload 必须原样保留',
    );
  });
});

test('T1-02 复制后回收失败不会改动 `.weavespace` 任一字节（树指纹比较）', async () => {
  await withProvider(async (h) => {
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);
    assert.equal((await h.provider.trashEntry!('op-seed-0001', 'a.md', sourceIdentity!)).status, 'MOVED');

    const copyRoot = join(h.base, 'copy2');
    await cp(h.root, copyRoot, { recursive: true });
    const copyProvider = createLocalProvider({ rootDir: copyRoot, providerId: 'local:02a-r1-copy2' });

    const before = treeFingerprint(join(copyRoot, TRASH_DIR));
    const copySource = await copyProvider.identityOf!('b.md');
    const res = await copyProvider.trashEntry!('op-copy-0002', 'b.md', copySource!);
    const after = treeFingerprint(join(copyRoot, TRASH_DIR));

    assert.equal(res.status, 'REJECTED');
    assert.equal(before, after, '失败的尝试不得新增/删除/改写回收区里的任何文件（含临时文件）');
    assert.equal(readdirSync(join(copyRoot, TRASH_DIR)).some((n) => n.startsWith('.ws-tmp-')), false);
  });
});

test('T1-03 原位正常使用不受影响：连续两次回收都成功，标记字节始终不变', async () => {
  await withProvider(async (h) => {
    const first = await h.provider.identityOf!('a.md');
    assert.ok(first);
    const r1 = await h.provider.trashEntry!('op-live-0001', 'a.md', first!);
    assert.equal(r1.status, 'MOVED', `${r1.status}/${r1.errorCode ?? '-'}`);

    const markerAfterFirst = readFileSync(h.markerPath());

    const second = await h.provider.identityOf!('b.md');
    assert.ok(second);
    const r2 = await h.provider.trashEntry!('op-live-0002', 'b.md', second!);
    assert.equal(r2.status, 'MOVED', `第二次回收也必须成功：${r2.status}/${r2.errorCode ?? '-'}`);

    assert.deepEqual(readFileSync(h.markerPath()), markerAfterFirst, '同一根实例的后续回收不得重写标记');
    assert.equal(statSync(h.payloadPath('op-live-0001')).isFile(), true);
    assert.equal(statSync(h.payloadPath('op-live-0002')).isFile(), true);
  });
});

test('T1-04 复制后恢复同样以拒绝收场（不以"改写历史"收场）', async () => {
  await withProvider(async (h) => {
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);
    const moved = await h.provider.trashEntry!('op-rest-0001', 'a.md', sourceIdentity!);
    assert.equal(moved.status, 'MOVED');
    const size = statSync(h.payloadPath('op-rest-0001')).size;
    const markerBytes = readFileSync(h.markerPath());

    const copyRoot = join(h.base, 'copy4');
    await cp(h.root, copyRoot, { recursive: true });
    const copyProvider = createLocalProvider({ rootDir: copyRoot, providerId: 'local:02a-r1-copy4' });

    // 恢复到**原来的路径**（副本里 a.md 已被回收，目标为空），否则会先撞上"路径不符"
    const restored = await copyProvider.restoreEntry!('op-rest-0001', 'a.md', sourceIdentity!, size);
    // 复制出来的 payload 是**另一个 inode**，按记录身份必然对不上 → 只能拒绝
    assert.equal(restored.status, 'REJECTED', `${restored.status}/${restored.errorCode ?? '-'}`);
    assert.equal(restored.errorCode, 'ERR_TRASH_STATE_CONFLICT');
    assert.equal(statSync(join(copyRoot, 'a.md'), { throwIfNoEntry: false }), undefined, '不得写出目标文件');
    assert.deepEqual(readFileSync(h.markerPath(copyRoot)), markerBytes, '恢复路径也不得重写标记');
  });
});

/* ================================================================== */
/* 目标二 · Provider 路径读取                                          */
/* ================================================================== */

test('T2-01 结构闸门（不是行为证明）：Provider 必须统一走 readPathIdentity', () => {
  const source = readFileSync('packages/storage/local-provider.ts', 'utf8');

  assert.ok(
    /from '\.\/exact-identity-reader\.ts'/.test(source) && source.includes('readPathIdentity'),
    'Provider 必须 import 读取适配层入口',
  );
  const callSites = source.match(/await readPathIdentity\(/g) ?? [];
  assert.ok(callSites.length >= 8, `Provider 的路径身份读取必须走适配层，实际调用点 ${callSites.length} 个`);

  // 真正的闸门：不得再有内联的 bigint 路径读取（那就是"两套读法"）
  assert.equal(
    /lstat\([^)]*\{\s*bigint:\s*true\s*\}/.test(source),
    false,
    'local-provider.ts 内不得内联 lstat(..., { bigint: true })；一律经 readPathIdentity',
  );
});

test('T2-02 外部对象 rename 顶替占位 → 判 foreign（ERR_ENTRY_EXISTS），外部字节原样保留', async () => {
  await withProvider(async (h) => {
    const sourceIdentity = await h.provider.identityOf!('a.md');
    assert.ok(sourceIdentity);

    const foreign = join(h.outside, 'foreign-payload');
    writeFileSync(foreign, '', 'utf8'); // 0 字节：与占位外观完全相同

    h.onAfterReserve(() => {
      // 用 rename 顶替（而不是"先删再建"），确保测的是"另一个对象"而不是 inode 复用
      renameSync(foreign, h.payloadPath('op-swap-0001'));
    });

    const res = await h.provider.trashEntry!('op-swap-0001', 'a.md', sourceIdentity!);
    h.onAfterReserve(null);

    assert.equal(res.status, 'REJECTED', `${res.status}/${res.errorCode ?? '-'}`);
    assert.equal(res.errorCode, 'ERR_ENTRY_EXISTS', '必须由归属核验判 foreign，而不是"读不到身份"');
    assert.equal(readFileSync(h.payloadPath('op-swap-0001'), 'utf8'), '', '外部对象必须原样保留');
    assert.equal(readFileSync(join(h.root, 'a.md'), 'utf8'), '# a.md\n', '源文件不得被移动');
  });
});
