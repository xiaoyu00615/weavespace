# FS-IDENTITY-FIX-02A · 实施报告

> 把已经验收的无损身份模块接进真实 Provider 的**内部核验链**，同时**不动**任何对外
> 编码与持久化格式。本轮结束时不构成发布版本，也不代表精度风险关闭。

- 基线：`a15ffd90f857c67da272be992cf20447b66b06fa`（来源分支 `wip/fs-identity-fix-01-r1`）
- 分支：`wip/fs-identity-fix-02a`
- 冻结 main：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动）
- 基础模块 `packages/storage/exact-identity.ts`：`3b8fc607…`（**未修改**，与任务书冻结值一致）

---

## 1. 一句话结论

Provider 里"这是不是我刚创建的那个对象"这类**内部短生命周期判定**，从今以后用
bigint 精确比较；而"这个对象的身份字符串是什么"这类**对外/落盘**输出，本轮一处未动。
前者消除了一个真实的误判面（两个不同 `ino` 因 `String(number)` 舍入而相等），
后者保持协议与持久化字节不变，为 FIX-02B 的整批切换留出干净边界。

---

## 2. 批准的产品决策（D-1～D-6）

编号与内容以 `docs/evidence/fs-identity-design-01/legacy-compatibility-and-migration.md` §7
的**原始定义**为准（不沿用任何重新排列的编号）。本轮所有实现都受这六条约束。

| 编号 | 批准内容 | 本轮的落实方式 |
|---|---|---|
| **D-1** | 无法核验的旧回收记录继续保留、可查看原因，禁止自动恢复 | 本轮不迁移、不清理、不自动恢复；`unprovable` 语义保持（未来 FIX-02B 也按此接线） |
| **D-2** | 不自动升级、不覆盖、不删除原始历史身份；暂不引入 `identityLegacy` 字段 | 未改任何历史记录；`.ws-internal` 内容**逐字节不变**（`legacyIdentityText` 复现旧舍入）；未新增字段 |
| **D-3** | 优先保持现有配置版本，schema 变更需另行批准 | 未改 `workspace.json` / 清单 schema；未引入编码版本字段 |
| **D-4** | 保持对外协议字段形状，旧资源锚允许安全失效 | `identityOf` / `entryFacts` / `SaveResult.identity` 形状与取值口径均未变；锚未改 |
| **D-5** | 不支持精确身份的 Provider 保持能力受限，不退化为路径匹配 | 身份读取失败一律 fail-closed，**没有**任何"读不到就按路径比"的分支 |
| **D-6** | 孤儿回收目录保留并报告，不自动清理归属不明的对象 | 未新增任何清理逻辑；`releaseReservation` 仍只删"能证明是自己"的对象 |

**没有**任何一条被扩展解释。特别是 D-2：本轮明明已经把精确身份拿在手里，
仍然选择在写盘时降级成旧文本，而不是"顺手"把标记升级成精确值。

---

## 3. 实际生产接线范围

### 3.1 新增

| 文件 | 作用 | 规模 |
|---|---|---|
| `packages/storage/exact-identity-reader.ts` | 唯一知道 `{ bigint: true }` 的读取适配层 | 234 行 / 10977 B |
| `tests/suites/140-fs-identity-provider-reader.test.ts` | 真实磁盘 + 真实 Provider 的接线证据 | 566 行 / 19 用例 |
| `tools/fs-identity/mutations-fix02a.mjs` | 5 个探针（含 1 个"预期存活"的缺口量化） | 386 行 |

### 3.2 修改

| 文件 | 变更 | 规模 |
|---|---|---|
| `packages/storage/local-provider.ts` | 身份读取与内部比较改为 bigint；对外/落盘路径显式保持旧口径 | 3037 → 3124 行；**+136 / −49** |

### 3.3 明确未动

`exact-identity.ts`、`path-safety.ts`、`index.ts`、`project-registry/**`、`apps/**`、
`plugins/**`、Suite 139 及其余全部历史套件、协议、配置 schema/version、持久化编码、
DR01 已验收实现。冻结核验见 `logs/freeze-check.log.txt`。

`index.ts` 未加入新模块的导出：本轮新函数只被 `local-provider.ts` 直接 import，
不扩大包对外可见面。

---

## 4. 身份读取适配层接口

```ts
// packages/storage/exact-identity-reader.ts
export type IdentityReadFailure =
  | 'not-found'        // 只有 ENOENT / ENOTDIR
  | 'permission'       // EPERM / EACCES
  | 'io'               // 其余
  | 'unusable'         // 读到了，但 0 / 越界 / 非 bigint
  | 'no-bigint-stats'; // 调用方没带 { bigint: true }

export type IdentityReadResult =
  | { ok: true;  identity: ExactEntryIdentity; stats: BigIntStats }
  | { ok: false; reason: IdentityReadFailure; detail: string; code?: string };

export function identityFromStats(stats: BigIntStats): IdentityReadResult;
export async function readPathIdentity(absPath: string): Promise<IdentityReadResult>;
export async function readHandleIdentity(handle: FileHandle): Promise<IdentityReadResult>;
export function sameExactIdentity(a: ExactEntryIdentity | null, b: ExactEntryIdentity | null): boolean;
export function legacyIdentityText(identity: ExactEntryIdentity): string; // 唯一 Number()
export function classifyIdentityReadFailure(err: unknown): IdentityReadResult;
export function sizeAsNumber(stats: BigIntStats): number | null;
export function nlinkAsNumber(stats: BigIntStats): number | null;
```

设计要点：

1. **不 import `path-safety.ts`**。适配层不解析边界、不判断重解析点——那是调用方的事
   （B03：不为了统一读取而改变任何调用点的路径解析方式）。
2. **`identityFromStats` 是唯一入口**。路径与句柄只差"怎么拿到 Stats"，解析与拒绝
   共用同一段实现，避免两条入口在边界值上给出不同结论。
3. **失败不带身份**。`ok: false` 的分支里没有 `identity` 字段，测试断言
   `'identity' in result === false`——从类型上就不可能"伪造一个身份"。
4. **`classifyIdentityReadFailure` 导出**，因为 Windows 上造不出真实 `EACCES`，
   否则"权限错误不得折叠成不存在"这条规则永远测不到。

---

## 5. 路径读取与句柄读取的语义

| | 路径读取（`lstat`） | 句柄读取（`handle.stat`） |
|---|---|---|
| 证明什么 | **这个名字上**的目录项指向哪个对象 | **这个句柄绑定**的是哪个对象 |
| 不证明什么 | 读完之后的连续性（随时可能被替换） | 名字是否仍指向该对象 |
| 是否跟随链接 | **否**（语义与 `lstat` 一致，不改 `stat`） | 不适用（句柄已绑定） |
| 句柄生命周期 | — | 不延长：调用方仍按原逻辑关闭 |

两者一起用才有意义：`readPlainFileSafely` 先按路径读、再打开、再按句柄读，
两次身份必须相等——这正是"读取过程中对象被换掉"的判定方式（E02-02 用真实删除+重建验证）。

**不宣称**句柄能锁住路径。`rename` 仍按路径发生，这是平台层缺口，不是本层能修复的。

---

## 6. 已改造的内部身份消费者

13 个入口（逐条见 `production-identity-wiring-matrix.md` §2）：

- 临时文件：`writeOwnFileAtomically`（句柄身份 + 目标身份 + 归属比较）、`tmpFileStillOwned`、`discardTmpFile`
- 内部标记/清单读取：`readPlainFileSafely`（路径 vs 句柄）
- 回收区目录：`prepareTrashRoot`（精确核验 + 兼容文本写盘）
- 排他占位：`reservePlaceholderOwned`、`probeReservation`、`releaseReservation`、`ensureReservationOwned`
- 结构变更：`moveEntry` 的 `reservationState` / `reserveExclusive`
- 回收 / 恢复：两者的占位段（复用上面同一段实现）

`EntryIdentity` 的类型从 `{dev:string,ino:string}` 改为 `ExactEntryIdentity`，
`sameEntryIdentity` 成为 `sameExactIdentity` 的别名。**没有**新建第二套身份类型——
两套类型并存会让"这条路径用的是哪一套"变成靠命名猜。

---

## 7. 未改造的对外身份生产入口

11 处（逐条见矩阵 §3 / §6），全部是"离开进程"或"落盘"的位置：

`identityOf`、`entryFacts.identity`、`committedIdentity`、`moveEntry` 结果确认、
`trashEntry` 源复核、`objectMatchesIdentity`、`payloadStillMatches`、
`restoreEntry` payload 核对、`trashPayloadFacts`、清单身份比较、`.ws-internal` 内容。

它们**今天仍然会把 `ino` 送进 double**。本轮的结论只覆盖内部核验，
**不得**表述成"生产身份已全部无损"。

---

## 8. 精度碰撞的确定性证据

`docs/evidence/fs-identity-fix-02a/test-and-mutation-report.md` §3 有完整推导，这里给结论：

1. **先证前提**：构造对 `a` / `b = a + 1`（`a` 取真实 ino 所在区域，若该区域还不到
   ulp=2 则退到 `2^53`），断言 `Number(a) === Number(b)` **且**
   `String(Number(a)) === String(Number(b))` —— 旧实现的持久化文本完全相同。
2. **再证区分**：`sameExactIdentity({dev,ino:a},{dev,ino:b}) === false`，
   `encodeExactIdentity` 也给出不同串且都能解析回 `exact`。
3. **明确边界**：这是**构造样本**，不是"真实文件系统上发生了碰撞"。真实文件不可能
   由测试创建出碰撞 ino，所以 E06 的断言全部落在"比较入口"这一侧。

顺带的事实（不作为断言，只作诊断）：本机 NTFS 上 `ino` 约 `1.4×10^15`，**低于** `2^53`；
但别的卷/文件系统会超过（DESIGN-01 的实测样本 `11258999070272339` 就超过）。
所以"今天没碰撞"不能当成"永远没碰撞"。

---

## 9. 真实文件系统证据（E01–E07）

| 编号 | 断言 | 平台说明 |
|---|---|---|
| E01-01/02/03 | 适配层 === `lstat({bigint:true})` === 编码来源；目录可读；链接读的是链接自身 | — |
| E02-01/02 | 同一对象句柄=路径；打开期间替换后句柄仍指原对象、路径指新对象 | Windows 允许开着句柄删除（`FILE_SHARE_DELETE`）；若平台不允许，用例降级为"句柄仍指原对象"并 diagnostic |
| E03 | 同卷 `rename` 身份保持；内容相同的另一个文件身份不同 | — |
| E04-01/02 | 覆盖保存后目录项指向新对象；提交证据仍是旧编码文本且与 `identityOf` 逐字一致 | — |
| E05-01..04 | 不存在 / 权限 / IO / 不可用 四类分开；失败不带身份；非身份字段显式转换 | `EACCES` 无法真实制造，改用分类函数直测 |
| E06-01..03 | 碰撞前提 → 精确区分；编码可区分；真实 ino 量级只作诊断 | 构造样本，非真实碰撞 |
| E07-01..03 | 0 字节替换 / 同字节数替换 → 拒绝且外部对象原样保留；占位被删 → 重新占位成功 | 用既有 `afterMoveReserve` 注入点，真删真建 |

---

## 10. 变异结果

| ID | 变异 | 期望 | 结果 |
|---|---|---|---|
| P01 | 路径身份读取改回默认 number Stats | E01-01 变红 | **KILLED**（E01-01/02/03、E02-01 全红） |
| P02 | 句柄身份读取改回默认 number Stats | E02-01 变红 | **KILLED**（E02-01/02、E07-01/02 全红） |
| P03 | 内部比较改成 `Number` 比较 | E06-02 变红 | **KILLED** |
| P04 | 绕过占位归属核验 | E07-01/02 变红 | **KILLED** |
| P05 | 内部比较换回"兼容文本"比较 | 预期存活 | **SURVIVED（如预期）**——见 §11 |

4 个必须咬住的全部咬住；恢复后两个文件 SHA 均回到基线值（脚本内断言 + 事后复核）。
判定纪律沿用 FIX-01-R1：语法/导入错误、spawn 失败、超时一律 `PROBE-ERROR`，不得冒充咬住。

---

## 11. 诚实标注：一个被量化的判别力缺口

P05 把 Provider 内部比较换回 `legacyIdentityText(left) === legacyIdentityText(right)`，
**Suite 140 全绿**。原因不是测试写错，而是物理限制：真实文件系统上无法制造
"两个不同对象、但身份文本相同"的文件——那需要两个 `ino` 落在同一个 double 上，
而 `mkstemp` 给不出这种值。

因此本轮**不能**声称"Provider 内部比较已退化为文本比较时测试会发现"。
缓解手段有三条，都不算修复：

1. E06-02 直接测被指向的函数（`sameExactIdentity`）——P03 咬住它；
2. `local-provider.ts` 里 `sameEntryIdentity` 是一个**单行别名**，代码审查成本低；
3. 若将来出现"能注入观测身份"的测试夹具，应把 P05 转成必咬探针。

把这条写进报告而不是删掉 P05，是因为"测不出来"本身是必须交付的信息。

---

## 12. 全量门禁

| 命令 | 结果 |
|---|---|
| Suite 139 | 53 / 53 pass |
| Suite 140（新增） | 19 / 19 pass |
| Suite 86 / 89 / 103 | 17 / 6 / 22 pass |
| 临时文件 / 占位 / 移动 / 回收 / 恢复相关（74,78,79,80,87,88,90,91,92,93,94,96,99） | 全 0 失败 |
| Suite 124–138 | 全 0 失败 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0 |
| `npm run build:shell` | exit 0 |
| `npm run test:p0` ×3 | **2625 / 2622 pass / 0 fail / 2 skip / 1 todo**，三次之间源码字节逐字节相同 |
| `git diff --check` | exit 0 |
| 冻结核验 | 与获准清单集合相等 |

基线 2606 → 2625，**+19**，正好等于新增 Suite 140 的用例数。没有新增 skip / todo。

---

## 13. 冻结核验

允许改的 3 个文件（2 新增 + 1 修改）之外，`packages apps plugins tests` 无任何变化；
`exact-identity.ts` 的 SHA 仍是 `3b8fc607…`。详见 `logs/freeze-check.log.txt`。

---

## 14. FIX-02B 必须同步切换的生产入口

见 `fix-02b-cutover-plan.md`：11 个入口 + 3 种持久化介质，**必须作为一次完整兼容单元**
发布；任何单独上线都会造成口径不一致（提交证据 ≠ 实时读数、旧记录 ≠ 新读数）。

---

## 15. 尚未解决的历史身份风险

- **`RISK-FS-IDENTITY-01` / `02` 仍然开放**，本轮没有关闭任何一条。
- `.ws-internal` 的目录身份文本仍是有损的（D-2 要求不覆盖旧值）。
- 对外 `dev:ino` 仍是舍入值 → 超过 `2^53-1` 的 `ino` 上，"同一对象"判定仍可能出错
  （hidden / metadata / 回收记录全部依赖它）。
- `rename` 与"核验"之间的竞争窗口未消除（平台无按身份原子移动的原语）。
- 精确 ID 被真实复用（删除后重建恰好拿到同一个 `ino`）无法用任何 bigint 手段识别。

---

## 16. Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/fs-identity-fix-02a` |
| 父提交 | `a15ffd90f857c67da272be992cf20447b66b06fa` |
| 远程分支 | 推送后与本地 HEAD 一致（`git ls-remote` 现查现比，本表不写死 SHA） |
| `main` / `origin/main` | `79b99e53…`（未动） |
| 工作区 | 干净 |
| 未使用 | amend / rebase / merge / worktree |

**状态：READY_FOR_GPT_REVIEW**。未启动 FIX-02B，未切换持久化编码，未迁移任何历史记录，
未修改 Host / Shell，未合并 main，未宣称达到安全发布条件。
