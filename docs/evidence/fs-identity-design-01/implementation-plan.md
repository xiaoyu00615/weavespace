# 实施任务拆分（FS-IDENTITY-DESIGN-01 / 阶段 H + 阶段 I）

**本文件是给"下一轮实施"的任务书，不是实施。**
**未获得设计批准之前不开始 FIX-01；本文件也不构成批准。**

---

## 1. 拆分原则

1. **每个阶段可独立验收**：能单独跑通门禁、单独判断"做完了没有"；
2. **每个阶段可独立回滚**：回滚 FIX-02 不需要回滚 FIX-01；
3. **先底座后接线**：FIX-01 不改变任何生产行为，只新增模块与测试；
4. **测别人之前先测自己**：新模块的判别力必须用变异探针证明（§7），
   而不是"跑通了就算"；
5. **不允许"顺手"**：每阶段明确列出**冻结文件**，越界即视为返工。

依赖关系（允许按实际调整，但不得把全部工作塞进一个大任务）：

```
FIX-01（模块 + 纯函数测试）
   ├─→ FIX-02（消费者接线 + 兼容 + 资格）
   │        └─→ FIX-03（P0 事务加固）
   └────────────────────────────→ FINAL（综合验证 + 风险验收）
```

FIX-03 与 FIX-02 有一部分互不依赖（临时文件名、manifest 诊断字段），可以先做；
但"占位归属改用句柄"依赖 FIX-01 的 `FreshIdentity`。

---

## 2. FIX-01 · 无损身份基础模块与确定性测试

### 2.1 范围

| 项 | 内容 |
|---|---|
| 目标 | 提供一个不可能产生 `number` 精度损失的身份模块，并且它的判别力被测试证明 |
| 新增 | `packages/storage/exact-identity.ts` |
| 新增测试 | `tests/suites/<新号>-fs-identity-exact.test.ts`（纯函数，不碰磁盘） |
| **不接线** | **不修改 `local-provider.ts` 的任何现有函数**。这一阶段生产行为零变化 |

### 2.2 允许修改 / 冻结

| 允许 | 冻结 |
|---|---|
| `packages/storage/exact-identity.ts`（新建） | `apps/shell/**` |
| 新增测试文件 | `apps/server/**` |
| `tests/suites/index.ts`（若需注册） | `packages/storage/local-provider.ts` |
| | `packages/storage/path-safety.ts` |
| | 既有 `tests/suites/**`（不得改断言） |

### 2.3 生产契约

```ts
export interface ExactEntryIdentity { readonly dev: bigint; readonly ino: bigint }

export function encodeExactIdentity(id: ExactEntryIdentity): string;   // wsid1:<dev>:<ino>
export function parseStoredIdentity(raw: string): ParsedIdentity;      // exact | legacy | invalid
export function matchRecord(record: ParsedIdentity, current: ExactEntryIdentity): RecordMatch;
export function assertUsableIdentity(id: ExactEntryIdentity): void;    // dev/ino 非 0、≤ 2^64-1
```

四条硬约束（写进 TSDoc，缺一视为未完成）：

1. 模块**不导出**任何接受 `number` 的身份入口；
2. 不导出 `FreshIdentity` 的解析/构造入口（`exact-identity-contract.md` §7）；
3. `matchRecord` 的三值不得折叠；
4. 模块不 `import` 任何 `fs` —— 它是**纯函数**，读取由调用方完成。

### 2.4 测试要求（对应 §6 H01）

- 相邻大整数 Number 碰撞 → 编码必须不同；
- 安全区间值 → 编码与旧格式的十进制**逐字符一致**（除了前缀）；
- `dev=0` / `ino=0` / 超 `2^64-1` → `assertUsableIdentity` 抛错；
- 表驱动非法输入：前导零、`+`、空段、大写前缀、缺段、超长；
- 三值覆盖：`match` / `mismatch` / `unprovable`（含 `legacy-unsafe` 与 `legacy-possibly-rounded`）。

### 2.5 兼容要求

无。本阶段不读任何持久化数据。

### 2.6 回滚

删除新模块与新测试即可，零影响。

### 2.7 验收条件

| 编号 | 条件 |
|---|---|
| A-01 | 新测试全绿，且**至少 4 个用例在变异探针下变红**（§7 P1/P2/P3/P6） |
| A-02 | `npm run typecheck` / `typecheck:apps` exit 0 |
| A-03 | `git diff --name-only` 只含 §2.2 允许的文件 |
| A-04 | 全量既有测试 **零改动**（`git diff -- tests/suites` 只看新增文件） |

### 2.8 停止条件

- 出现"为了测试方便"而修改生产函数的冲动 → 停止，改用纯函数测试；
- 发现必须改 `path-safety.ts` 才能让 `encodeExactIdentity` 与根令牌自洽 → 停止，
  说明根令牌**不需要**自洽，两者是不同概念（`exact-identity-contract.md` §9）。

---

## 3. FIX-02 · 生产消费者接线、历史兼容与资格保护

### 3.1 范围

| 项 | 内容 |
|---|---|
| 目标 | 12 个入口改用精确身份；历史值按 L-1…L-10 处理；破坏性入口要求 `FreshIdentity` |
| 修改 | `packages/storage/local-provider.ts`、`apps/server/src/server.ts`（`metadataMigration` 段）、`apps/server/src/trash.ts`（三值化）、`apps/server/src/store/file-store.ts`（诊断字段，不改去重语义） |
| 新增测试 | 兼容矩阵（H03）、入口一致性（H02）、旧值不能取得资格（H03-b） |

### 3.2 允许修改 / 冻结

| 允许 | 冻结 |
|---|---|
| `packages/storage/local-provider.ts`（仅 §4 表格里的 12 个入口 + 签名） | `packages/storage/path-safety.ts`（根契约） |
| `apps/server/src/{server,trash,metadata,hidden,hidden-refresh,structure-change}.ts` | `apps/shell/**`（含 `unsaved-marks.ts` 的 `identityOf`） |
| `apps/server/src/store/file-store.ts`（仅新增诊断字段） | 生产协议字段名与响应形状 |
| 新增测试文件 | 既有 `tests/suites/**` 的断言 |

### 3.3 生产契约

1. 所有落盘身份写 `wsid1:…`；读取侧兼容三种（`wsid1` / legacy-safe / legacy-unsafe）；
2. 破坏性方法签名要求 `fresh: FreshIdentity`，缺失即拒绝（`ERR_ENTRY_IDENTITY_UNVERIFIED`）；
3. `metadataMigration` 从 `'moved' | 'none' | 'failed'` 扩展为可区分"无法确认"——
   **协议形状变更，需单独批准**（见 §3.7）；
4. `reconcileTrash` 的 `conflicted` 拆成 `conflicted` 与 `unverifiable` 两个内部状态，
   **对外仍映射 `conflicted`**（不破坏协议）。

### 3.4 测试要求

| 用例 | 内容 |
|---|---|
| H02 | 同一个真实文件经 `identityOf` / `entryFacts` / `moveEntry` / `trashEntry` / `restoreEntry` / `writeConditional` 得到**同一个**精确身份 |
| H03-a | 预置 L-1…L-10 十种记录，验证读取/展示/隐藏方向/保留 |
| H03-b | L-2 与 L-8 记录**不能**触发 `moveEntry`/`trashEntry`/`restoreEntry`（必须 `REJECTED`） |
| H03-c | `legacy-safe` 记录可以匹配（`matchRecord` → `match`），且**不**做 `Number()` 转换（静态检查） |
| H04 | 见 §6 |

### 3.5 兼容要求

- 旧记录一条都不删、不合并、不改写（除非有 `FreshIdentity` 现场驱动）；
- `metadataAnchorOf` 输出逐字节不变（INV-C11）；
- 根令牌逐字节不变（INV-C7）。

### 3.6 回滚

FIX-02 是唯一会**改写持久化值**的阶段。回滚方案：

1. 保留 `identityLegacy`（决策 D-2 选 (a)）→ 回滚时读旧字段即可；
2. 若 D-2 选 (b) 原地覆盖 → **回滚前必须导出快照**，且需产品明确接受"降级后回收区不可恢复"。

### 3.7 需要批准的协议变更

| 变更 | 影响 | 建议 |
|---|---|---|
| `metadataMigration` 增加 `'unverifiable'` | Shell 需要识别新值（否则显示"未知"） | **需要批准**；备选：保持三值，把原因放进新字段 `metadataMigrationReason` |
| `trash` 记录新增 `state: 'unverifiable'` | 配置 schema 变化 | 不建议；改为内部判定 + 对外 `conflicted` |

**默认选择"不改变对外协议"**，新增诊断字段而非新增枚举值。

### 3.8 验收条件

| 编号 | 条件 |
|---|---|
| B-01 | H02、H03 全绿 |
| B-02 | 既有 Suite 86/89/103 **原断言一行未改**且全绿 |
| B-03 | `git diff -- tests/suites` 只有新增文件 |
| B-04 | 12 个入口全部 `{ bigint: true }`（静态检查脚本） |
| B-05 | 配置里新增身份全部带 `wsid1:`（写路径断言） |
| B-06 | 变异探针 P2/P3/P5 各咬住至少一个用例 |
| B-07 | 根令牌、资源锚的冻结测试通过 |

### 3.9 停止条件

- 发现必须改 `hidden.ts` 的"继续隐藏"方向才能过测试 → 停止。方向不能改，改测试；
- 发现旧记录无法在不改写的前提下通过 → 停止，回到决策 D-1/D-2，不得自行选择；
- 发现 `restoreEntry` 无法在不改协议的前提下表达 `unprovable` → 停止，走 §3.7 批准流程。

---

## 4. FIX-03 · P0 破坏性事务加固

### 4.1 范围

| 项 | 内容 | 依赖 |
|---|---|---|
| 临时文件名加随机量（`randomUUID`） | 消除 R-5 | 无 |
| `manifest.json` 增加 `identityEncoding` 诊断字段 | 可观测性 | 无 |
| `UNKNOWN` 携带"核验时读到的真实身份" | 下一次失败可定位 | FIX-01 |
| 占位归属复核改用 `handle.stat({bigint:true})` | 缩小 R-2 | FIX-01 |
| 孤儿 op 目录策略（`manifest` 无 `payload`） | 清理或报告 | 决策 D-6 |
| 拒绝路径不再留孤儿 manifest | 让"拒绝 = 零副作用"成立 | 决策 D-6 |

### 4.2 允许修改 / 冻结

| 允许 | 冻结 |
|---|---|
| `packages/storage/local-provider.ts`（占位/回收/恢复段） | `apps/shell/**` |
| 新增测试文件 | `packages/storage/path-safety.ts` |
| | 既有测试断言 |

### 4.3 生产契约

- **不新增平台依赖、不使用原生扩展**（`transaction-and-platform-safety.md` §11）；
- 不改变 `MOVED` / `REJECTED` / `UNKNOWN` 的既有语义，只增加诊断信息；
- 占位/回收/恢复的**执行顺序不变**（顺序本身就是安全证据）。

### 4.4 测试要求（H05）

| 用例 | 内容 |
|---|---|
| H05-a 旧身份碰撞 | 用 `faults.lstatImpl` 注入"替换对象与旧身份相同"的 Stats 桩，验证破坏性操作被拒绝 |
| H05-b 外部替换占位 | 占位建立后删除并重建，验证 `ensureReservationOwned` 判 `foreign` 或 `UNKNOWN`，且**不删除外部对象** |
| H05-c 历史 payload | 预置"记录旧值 + payload 新值"，验证 `conflicted` 而非 `missing` |
| H05-d 崩溃恢复 | 在 4 个崩溃点（P-5/P-6/P-7/P-8）各注入一次，验证启动对账结论正确 |

### 4.5 回滚

删除诊断字段与名随机量即可；孤儿目录策略若涉及删除，**必须**先有"仅删除可证明属于自己"的判据，
否则不实施。

### 4.6 验收条件

| 编号 | 条件 |
|---|---|
| C-01 | H05 四组全绿 |
| C-02 | 变异探针 P4（绕过占位归属）咬住 H05-b |
| C-03 | 无新增依赖（`package.json` 零 diff） |
| C-04 | 既有 Suite 86/89/103 原断言全绿 |

### 4.7 停止条件

- 需要原生 API 才能通过 → 停止，把该条降级为"文档化残余风险"；
- 孤儿目录清理需要"猜测归属" → 停止，改为"只报告不清理"。

---

## 5. FINAL · 综合验证与风险验收

### 5.1 内容

1. 全量门禁：`test:p0` / `typecheck` / `typecheck:apps` / `build:shell` / `git diff --check`；
2. 兼容验证：用一份**真实的旧 `workspace.json`**（含 L-1…L-10）跑一遍冷启动 + 列表 + 回收 + 恢复；
3. 变异验证：§7 六个探针全部执行，记录"咬住/未咬住"；
4. 风险验收：逐条对照 `RISK-FS-IDENTITY-01/02` 与 Suite 86 `R1-02c`，给出"关闭/仍打开/部分"，
   **不得**因为"测试通过"就判关闭。

### 5.2 验收条件

| 编号 | 条件 |
|---|---|
| F-01 | 五条门禁全绿，且日志入库 |
| F-02 | 旧配置冷启动无异常，记录零丢失、零静默改写 |
| F-03 | 六个探针的"咬住/未咬住"如实记录（未咬住必须解释为什么保留该测试） |
| F-04 | 三个历史风险逐条给出证据化结论，禁止"因为重跑通过所以关闭" |
| F-05 | 回滚演练：从备份恢复一次，记录实际后果（含"回收区停在 conflicted"） |

---

## 6. 确定性验收设计（H01–H06）

### H01 · 精度测试（必须打到生产编码函数）

| 用例 | 输入 | 断言 |
|---|---|---|
| H01-1 | 构造 `seq=33`、记录号 1837759 与 1837760（Number 相同） | `encodeExactIdentity(a) !== encodeExactIdentity(b)` |
| H01-2 | `2^53` 与 `2^53+1` | 同上；且 `BigInt(Number(a)) === BigInt(Number(b))`（证明前提成立） |
| H01-3 | 安全区间 `seq=4`、相邻记录号 | 编码不同，且**旧格式十进制串**与新编码去前缀后逐字符相同 |
| H01-4 | `dev=0` / `ino=0` / `ino=2^64` | `assertUsableIdentity` 抛 `ERR_ENTRY_IDENTITY_UNAVAILABLE` |
| H01-5 | `matchRecord(legacy-unsafe, exact)`，且 `String(Number(exact.ino)) === record.ino` | 返回 `unprovable`，**不是** `match` |
| H01-6 | `matchRecord(legacy-safe, exact)` 相等 | 返回 `match`，`precise=false` |

**判别力要求**：H01-1 必须能在"把 `encodeExactIdentity` 改成 `String(Number(ino))`"时变红
（探针 P2）。若不变红，说明测试只证明了 JS 数学常识，没打到生产函数。

### H02 · 生产入口一致性

同一真实文件（临时目录内）：

```
identityOf(p) === entryFacts(p).identity
              === writeConditional 返回的 identity
              === trashEntry 返回的 identity
              === restoreEntry 返回的 identity
              === moveEntry 后 identityOf(新路径)
```

并要求：这六个值全部以 `wsid1:` 开头，且彼此**逐字符**相等。

### H03 · 旧身份兼容

| 用例 | 断言 |
|---|---|
| H03-1 | 十种记录（L-1…L-10）都能被读取，不抛异常 |
| H03-2 | L-5/L-6/L-7 不参与展示，但**记录仍在配置里**（读后写回，字节等价） |
| H03-3 | L-2/L-8 的隐藏记录在列表上**仍然隐藏** |
| H03-4 | L-2/L-8 尝试 `restoreEntry` → `REJECTED`，payload 仍在，记录未变 |
| H03-5 | 同一路径两条记录（L-9）只让身份匹配的那条生效，另一条**不删除** |
| H03-6 | 跨项目同路径（L-10）互不影响 |

### H04 · 错误对象保护（对既有 Suite 86/89/103 的确定性版本）

**关键约束：不依赖"偶发分配到大 inode"，也不改原断言。**

做法：复用仓库已有的**仅测试注入**观测点（`StorageFaultHooks.lstatImpl`），
让"替换对象"的 Stats 桩与旧身份**必然**相同：

| 用例 | 注入 | 期望 |
|---|---|---|
| H04-1（对应 Suite 89） | 替换对象的 `lstat` 返回与 stale 身份相同的 `ino` | `REJECTED` / `ERR_ENTRY_SOURCE_CHANGED`（精确比较下应当如此） |
| H04-2（对应 Suite 89 反例） | 同上，但精确 bigint 不同、number 相同 | 仍然 `REJECTED`——**这是本轮修复要带来的行为变化** |
| H04-3（对应 Suite 86） | `afterCommit` 替换后，提交证据不得变 | `identity` 仍是临时对象的精确身份 |
| H04-4（对应 Suite 103） | `setY` 返回 409 | `metadataMigration` 为 `none`，且**新诊断字段**指出 `candidates-empty` |

H04-2 是整个方案的核心用例：它证明"精度碰撞不再导致误判"，且**不需要**依靠真实分配。

### H05 · 占位与事务

见 §4.4。

### H06 · 变异验证

见 §7。

---

## 7. 变异探针清单

| 编号 | 变异 | 必须咬住的用例 | 咬不住时的处置 |
|---|---|---|---|
| P1 | 把身份读取改回默认（number）Stats | H01-1、H02 | 若咬不住 → H01 没打到生产函数，重写 |
| P2 | `encodeExactIdentity` 改为 `String(Number(ino))` | H01-1、H04-2 | 同上 |
| P3 | 允许 `legacy → exact` 转换（`BigInt(Number(...))`） | H03-4 | 若咬不住 → H03 缺"资格"断言 |
| P4 | `releaseReservation` 不比对身份直接 unlink | H05-b | 若咬不住 → H05-b 缺"外部对象仍在"断言 |
| P5 | 提交证据改成 rename 后回读目标 | H04-3、Suite 86 | 若咬不住 → 说明原用例已覆盖，记录即可 |
| P6 | `matchRecord` 把 `unprovable` 折叠成 `mismatch` | H03-3、H03-4 | 若咬不住 → 缺"隐藏方向"断言 |

**记录纪律**：探针执行后必须写下"哪个用例变红、哪个仍然绿、为什么仍然绿"。
INV-01 已经有先例（R2-02 的探针 B/B2 回退后仍绿，如实记录为"纵深防御，不夸大判别力"）。
本轮沿用同一纪律：**未咬住的探针不得删掉测试，也不得宣称判别力已证明。**

---

## 8. 阶段与风险的对应

| 风险 | 由谁处理 | 能否关闭 |
|---|---|---|
| H01 精度损失 | FIX-01 + FIX-02 | 能（编码层），但"历史记录已失真"不可逆 → 只能**停止恶化** + 标注 |
| H02 文件系统 ID 复用 | 无法在代码层关闭 | **不能**。只能靠 D03 的现场核验 + 可恢复设计降低后果 |
| H03 编码不一致 | FIX-02 | 能 |
| H04 提交证据时点 | 已正确，FIX-02 保持 | 保持 |
| H05 TOCTOU | FIX-03（只能缩小） | **不能**，残余风险必须文档化 |
| H06 记录绑定/迁移 | FIX-02（`'none'` 三值化 + 可观测性） | 部分：能区分，不能保证正确 |
| RISK-FS-IDENTITY-01/02 | FINAL 逐条评估 | **不得提前宣布关闭** |

**明确写在最前面的一条**：即使 FIX-01…FINAL 全部完成并通过，
`RISK-FS-IDENTITY-01` 与 `RISK-FS-IDENTITY-02` 也只可能被判定为
"已定位 + 已有针对性防护 + 仍无法证明历史那次的具体路径"。这不等于关闭。

---

## 9. 未决事项（进入实施前必须定）

| 编号 | 事项 | 归属 |
|---|---|---|
| U-1 | 决策 D-1（L-2/L-8 回收记录如何呈现） | 产品 |
| U-2 | 决策 D-2（是否保留 `identityLegacy`） | 架构 |
| U-3 | 决策 D-6（孤儿 op 目录策略） | 架构 |
| U-4 | `metadataMigration` 是否新增 `'unverifiable'` | 协议/产品 |
| U-5 | `FreshIdentity` 的有效期阈值（建议 2000 ms） | 架构 |
| U-6 | 是否把 `identity:audit` 诊断命令纳入交付 | 产品 |
| U-7 | 是否需要在真实普通 NTFS 用户机上复测序列号回绕 | 测试 |
