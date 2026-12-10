# 文件对象身份机制专项调查报告（FS-IDENTITY-INV-01）

**状态：READY_FOR_GPT_INVESTIGATION_REVIEW**
**性质：只读调查 + 独立实验 + 方案设计。未修改任何生产代码，未修复任何缺陷，未关闭任何风险。**
**结论边界：本报告只回答"当前身份机制能证明什么、不能证明什么、错判会影响什么"，不宣称工程达到安全发布条件。**

---

## 1. Git 基线

| 项 | 值 |
|---|---|
| 调查基线 | `5123e6840452917abfe82e6fdc700f5ab5e0519f` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-final-acceptance`（HEAD 与 origin 同名分支一致） |
| 调查分支 | `wip/fs-identity-inv-01`（从基线新建，无 amend / rebase / merge / worktree） |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（本地 == origin，未动） |
| 工作区起点 | 干净 |

提交链（未改写）：`53f9a0a → 3b40e80 → d31bf42 → 4b96c3d → 5123e68`。

## 2. 一句话结论

> 当前机制把"文件系统对象身份"实现为**默认 number Stats 的 `dev:ino` 字符串**；而项目根身份用的是 **BigInt Stats**。实测在 20000 个新建真实文件中，约 **0.185%** 的文件其身份串已经**不等于**该文件的真实 BigInt ID（低位被 double 舍入吃掉）；这些值一旦写进配置就会长期保存。这意味着"身份字符串相等"在当前实现里**不是**同一个文件对象的充分证明；但它是否足以单独解释三个历史失败，本轮**没有**得到直接证据。

三个历史失败**不是同一个根因**，必须分开处理：

| 失败 | 方向 | 本轮判定 |
|---|---|---|
| Suite 89 `P2-01t`（`MOVED`） | 应当不同 → 相同 | H01 有支持证据但未充分证明；H02 未复现 |
| Suite 86 `R1-02c`（相等） | 应当不同 → 相同 | 同上；且历史日志**无法**区分 H01/H02 |
| Suite 103 `R1-B03`（`'none'`） | 应当相同 → 不同 | **不可能**是 H01；更可能是 H06 或上游写入失败 |

## 3. 历史失败证据（独立复核）

### 3.1 RISK-FS-IDENTITY-01 · Suite 89 `P2-01t`

- 用例：`tests/suites/89-s11ux02c03p2-trash-crash.test.ts:330`
- 场景：创建 ORIGINAL → `identityOf` → unlink → 同名重建 REPLACED → `trashEntry(stale)`。
- 期望：`REJECTED` / `ERR_ENTRY_SOURCE_CHANGED`，替换对象原样保留，回收区无 payload。
- 实际：`MOVED`（`:345` 断言失败）。
- 证据：`docs/evidence/ui-f03-b4-r4-01-dr01/logs-int01/p0-run2-failure-excerpt.txt`（完整 TAP 块，未删改）。

这是**破坏性误判**：Provider 认为替换文件仍是原对象，把用户的新文件搬进了回收区。

### 3.2 RISK-FS-IDENTITY-02 · Suite 103 `R1-B03`

- 用例：`tests/suites/103-s11ux02c04r1-metadata-identity-host.test.ts:532`
- 场景：X 有历史标注 → 回收 X → Y 有标注 → 把 Y 移动到 X 的路径。
- 期望：`metadataMigration='moved'`、新旧两条记录都保留、移入对象显示自己的标注。
- 实际：`metadataMigration='none'`（`:548` 断言失败）。
- 证据：`docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4-r3/p0-identity-flake-excerpt.txt`。

这是**漏迁移**（数据可用性），方向与 3.1/3.3 相反。

### 3.3 Suite 86 `R1-02c` 关联观察

- 用例：`tests/suites/86-s11ux02c03p1r1-visibility-fixes.test.ts:426`
- 场景：正常保存 → 提交身份应等于磁盘对象；`faults.afterCommit` 删除并重建同名文件 → 提交身份应**不等于**磁盘对象。
- 实际：两者都是 `2398801474:53480245576860776`（`:454` 断言失败）。
- 证据：`docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e5-r1/p0-r1-1.log.txt:13857-13858`。

注意：该值 `ino = 53480245576860776 > 2^53`，是"不安全区间"的真实样本。但**只有舍入后的字符串**，没有 BigInt，因此仍无法区分"文件系统给了同一个 ID"与"两个 ID 落进同一个舍入桶"。

## 4. 当前身份机制的真实实现

### 4.1 文件对象身份

```ts
// packages/storage/local-provider.ts:399-405
function identityOfStats(stats: { dev: number | bigint; ino: number | bigint }): EntryIdentity {
  return { dev: String(stats.dev), ino: String(stats.ino) };
}
```

所有文件级身份都从这里或其等价写法出来：

- `identityOf()`：`lstat`（**无** `bigint` 选项）+ 模板串（`:1718-1732`）；
- `entryFacts().identity`：`lstat` + `${info.dev}:${info.ino}`（`:1786-1791`）；
- `moveEntry` / `trashEntry` / `restoreEntry` / `trashPayloadFacts`：同上；
- `writeConditional().identity`：rename **之前**对临时文件 `lstat`（`:1624-1630`）；
- 回收区标记与清单：目录身份写进 `.ws-internal` 与 `manifest.json`（`:686, :940, :1049`）。

### 4.2 项目根身份（另一套编码）

```ts
// packages/storage/path-safety.ts:241-252
export function buildRootToken(stat: RootStatLike): string {
  if (!stat.isDirectory()) throw rootChangedError(...);
  if (stat.ino === 0n) throw ...;
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;   // 全 BigInt，无精度损失
}
// :261-272  必须 statSync(..., { bigint: true })，注释写明"number 模式会丢精度"
```

`project-registry/root-status.ts:58-100` 同样用 `{ bigint: true }`。

**同一个仓库里，"根"用精确 BigInt，"文件"用 number。** 这不是笔误：`path-safety.ts:257` 的注释明确写了 number 会丢精度；文件身份那条路径没有跟上同一标准。

### 4.3 比较语义

`sameEntryIdentity` 只比较 `dev` 与 `ino` 字符串（`local-provider.ts:407-412`）。所有下游都按"相等 → 可信"使用：占位归属、回收对账、隐藏/标注生效、`verify()` 成功判定。

### 4.4 八种身份的区分

见 `identity-consumer-matrix.md` §0。要点：`opId`（幂等）、文档会话身份（进程内归属）、Shell 未保存标记（`projectId:path` 键）、持久化记录身份（历史绑定）、占位身份（短生命周期所有权）**都不是**文件对象身份。把它们统一成一个 `identity` 会让幂等、授权、会话语义一起改变。

## 5. 实验：精度与文件系统身份

完整方法与原始数据见 `reproduction-report.md` 与 `logs/`。

### 5.1 精度：确实会丢，但不是"每个文件都丢"

20000 个真实新文件（C:，同一卷）：

| 指标 | 值 |
|---|---|
| `ino > MAX_SAFE_INTEGER` | 54（0.27%） |
| `String(number)` ≠ BigInt | **37（0.185%）** |
| 碰撞对（不同 BigInt → 同一 number） | **0** |

真实样本：`14355223814084013 → 14355223814084012`、`128634064358607432 → 128634064358607420`。

**在活的业务路径上也成立**：B05 可见的 6 条样本里，有 4 条的 `record.identity` 与 BigInt 精确值相差 1~3（例：`...70440` vs `...70439`、`...22090` vs `...22087`）。也就是说，**长期保存的历史记录里，有一部分身份从一开始就不是真实 ID**。

### 5.2 文件系统身份：删除重建在当前环境**必然**换身份

600 轮 create → unlink → recreate：每一轮 `ino` 增量都恰好是 `2^48`。两次 2000/300 轮的分类统计里，"BigInt 相同"为 0，"number 相同"为 0。

结论只能到这一步：**当前环境对删除重建的判别能力强于普通 NTFS**（普通 NTFS 常复用 MFT 记录号、只递增 sequence）；因此本环境未复现 ≠ 用户机不会发生。

### 5.3 三个历史失败在当前环境均未复现

| 实验 | 轮次 | 结果 |
|---|---|---|
| B03（Suite 86 路径） | 150 | 150/150 正确判定，0 失败 |
| B04（Suite 89 路径） | 150 | 150/150 `REJECTED`，0 `MOVED` |
| B05（Suite 103 路径，真实 Host） | 30 + 200 | 230/230 `'moved'`、2 条记录，0 失败 |

**未复现不改变风险状态**。按任务书 §10，这里提交的是实验数据与能力边界，不是"风险消失"的结论。

## 6. 根因分类（逐假设）

| 假设 | 证据等级 | 依据 |
|---|---|---|
| **H01 默认 number Stats 造成大整数精度损失** | **有支持证据但未充分证明**（作为三个失败的直接根因）；**机制本身已由真实数据证实** | 37/20000 真实精度损失；配置中的身份已是舍入值。但未捕获"两个不同 BigInt → 同一 number"的真实对，也未在失败瞬间留下 BigInt。 |
| **H02 文件系统自身复用对象身份** | **未复现 / 当前环境无法验证** | 2600+ 轮删除重建、20000 文件扫描，`bigintSame` 为 0。本环境分配器每次重建换代次。普通 NTFS 的 MFT 复用行为在本环境观测不到。 |
| **H03 不同入口采用不一致的身份编码** | **已证实** | 根身份 BigInt（`path-safety.ts:241-272`、`root-status.ts:67`）vs 文件身份 number（`local-provider.ts:399-405`）。`identityOfStats` 的联合类型（number 或 bigint）让两条路径看起来等价，但实测 number 路径会丢精度；同一个"文件身份"概念因此有两种可信度。 |
| **H04 提交身份读取时点错误** | **已排除** | `committedIdentity` 在 rename **之前**对临时文件取（`:1624-1630`）；B06 证明 rename 后目标身份 == 临时身份。若在 rename 之后读目标，才会把外部替换对象当成自己的提交结果——代码没有这么做。 |
| **H05 身份比较存在 TOCTOU 窗口** | **已证实存在，但不足以解释三个失败** | `moveEntry` 10c/10d、`trashEntry` step 10 都把窗口压到"最后一次 lstat 与 rename 之间"；代码注释如实披露（`:2065-2068`、`:2609-2610`）。窗口存在是事实，但没有证据显示历史失败发生在窗口内。 |
| **H06 历史记录绑定/迁移错误，而非对象 ID 本身错误** | **有支持证据但未充分证明** | Suite 103 的 `'none'` 方向与精度碰撞相反；`verified` 为空有三种分支，其中"候选集合为空（Y 的记录根本没写进去，`ctx.set` 未被断言）"静态上最可疑（`reproduction-report.md` §4）。 |
| **H07 项目根身份与文件身份语义混淆** | **已排除** | 两套用途分离：`rootToken` 只用于根连续性与记录作用域，不进文件身份；`metadata.ts` 对 `path === ''` 单独用根令牌。未见混用。 |
| **H08 其他** | **有线索，未验证** | ① `writeConditional` 临时文件名 `.ws-tmp-${pid}-${Date.now()}`（`:1615`）无随机量，同毫秒同目录并发会共用路径；② 8.3 短路径会让项目被判 `UNAVAILABLE`（本轮 B05 首轮 30/30 503 即此原因），这是环境陷阱而非身份缺陷，但会伪装成"身份读不到"。 |

**不把三个失败归为同一根因**：3.1/3.3 是"该不同却相同"，3.2 是"该相同却不同"，后者在数学上不可能由 H01 产生。

## 7. 影响范围与风险分级

### 7.1 已复现的实际缺陷

| 缺陷 | 证据 | 严重度 |
|---|---|---|
| 约 0.185% 的真实文件，其**持久化身份不是真实 ID** | B01b 37/20000、B05 多条 | 中：单独不破坏数据，但它是"误判同类"的必要条件，且让任何基于 BigInt 的审计/恢复工具与配置不一致 |
| 文件身份与根身份两套精度标准 | 代码 + B01b | 中：契约不一致，后续任何"统一身份"改动都会踩到 |

### 7.2 未复现但结构上可能的影响（按危险度）

| 优先级 | 消费者 | 错判后果 | 依据 |
|---|---|---|---|
| **P0** | `trashEntry` / `moveEntry` 源身份核对 | 误移动用户文件（把替换对象搬走） | 矩阵 #1/#2；Suite 89 历史 `MOVED` |
| **P0** | 临时占位归属 `reservationState` / `releaseReservation` | 删除或覆盖外部同名对象 | 矩阵 #3；B06 证明占位被重建后身份会变，但若编号复用则不会 |
| **P0** | `reconcileTrash` 的 payload 身份 | 把外部对象认成自己的回收 payload，恢复时搬到用户路径 | 矩阵 #5；`trash.ts:173,193,220,229` |
| **P1** | 元数据迁移 `commitMetadataRelocate` | 标注跟着错误对象走，或漏迁移（`'none'`） | 矩阵 #11；Suite 103 历史 |
| **P1** | 隐藏记录 / 元数据记录绑定 | 新对象继承旧隐藏/旧标注 | 矩阵 #7/#9 |
| **P2** | 资源锚 | 误拒（可用性） | 矩阵 #10 |
| **P2** | 项目根身份 | 根被替换仍当同一项目（授权边界） | 矩阵 #12；当前实现用 BigInt，风险最低 |

### 7.3 单独评估

- **文档会话**：`SessionIdentity` 是 `providerId + path + resourceId`（`document-service.ts:66-67`），不依赖 `dev:ino`。文件身份误判**不会**直接让会话串台；但元数据/隐藏的锚误判会影响会话前置条件。
- **项目授权边界**：由 `rootToken`（BigInt）守护，与文件身份解耦。当前实现下风险低。
- **多窗口竞争**：DR01 已用 `workspaceKey` / 修订号 / 票据治理，不依赖文件对象身份。本轮 B07 也未看到并发改变身份分配。
- **事务崩溃恢复**：回收区 `manifest.json` + `.ws-internal` 都记录身份；若身份本身是舍入值，恢复侧比对的仍是同一个舍入值（自洽），但无法证明"payload 就是当初那个对象"。这是**证明力不足**，不是立刻的数据破坏。
- **持久化旧身份兼容性**：配置里已有大量 `dev:ino`（number 形式）记录。任何改成 BigInt 的方案都必须能识别"旧值可能是舍入值"，否则会把所有旧记录判成 `rebound`。

## 8. 修复方案对比（只设计，不实施）

完整评估见 `repair-options.md`。摘要：

| 方案 | 能解决 | 不能解决 | 结论 |
|---|---|---|---|
| **A. 统一 BigInt 精确身份** | H01（精度）、H03（编码不一致） | H02（真实 ID 复用）、H05（TOCTOU）、H06 | **建议作为第一步**：成本低、收益确定、可独立验收 |
| **B. 增强对象凭据（创建时间/内容版本）** | 在"同 ID 复用"下提供额外区分 | 不能单独当身份；创建时间可被复制/精度有限；内容哈希不适用于目录与未读文件 | 作为**辅助判据**，仅在 P0 操作上组合使用 |
| **C. 短生命周期强所有权证明（句柄/占位/原子操作）** | H05 窗口、占位归属 | 跨平台语义差异大；Windows 上 `FILE_FLAG_OPEN_REPARSE_POINT` / 句柄级操作需要原生能力 | 对 P0 的"占位-rename"链路最有价值，但要单独评估平台成本 |
| **D. 按用途拆分契约** | 概念混淆（八种 identity） | 不直接提升精度 | **必须与 A 同时做**：明确"记录匹配 / 操作资格 / 提交证明 / 根身份"四类，禁止再出现"一个 identity 走天下" |

推荐组合：**A + D 先行**（精度与契约），**C 仅在 P0 链路试点**，**B 作为可选辅助**。不建议做"全局统一 identity 对象"。

## 9. 建议的后续实施范围（不在本轮执行）

1. **先补可观测性**（最小改动、最高收益）：身份比较失败时同时记录 BigInt 与 number 两个视角；`identityOf` 增加可选 `{ exact: true }` 只读入口，供诊断使用。没有这一步，下一次同类失败仍然无法定位。
2. **统一文件身份编码**：`identityOfStats` 改 BigInt；`lstat`/`stat`/`handle.stat` 全部 `{ bigint: true }`；输出加编码版本前缀（如 `v2:dev:ino`），旧值按 `v1` 兼容读取。
3. **拆分契约**：区分 `recordIdentity`（持久化匹配，允许弱证明）、`operationEligibility`（短生命周期资格，必须强证明）、`commitEvidence`（提交结果）、`rootIdentity`。
4. **P0 链路试点强所有权**：`moveEntry` / `trashEntry` 的"占位 → rename"用句柄或平台原语收紧，而不是继续叠加 `lstat`。
5. **迁移与回滚**：旧记录不改写；读取侧按"v1 值可能不精确"处理，写入侧一律 v2；提供一次性"重新核验并升级"的诊断命令（默认不自动执行）。

## 10. 未解决问题

1. 三个历史失败在当前环境**均未复现**；无法给出"已定位到具体代码行"的结论。
2. 没有捕获"两个不同 BigInt → 同一 number"的真实样本，精度碰撞的**发生概率**无法估计。
3. 历史日志不带 BigInt，H01 与 H02 在证据上不可区分；要区分必须在失败瞬间留双视角。
4. Suite 103 `'none'` 的三种分支中，B-3（`ctx.set` 未成功导致候选为空）只是静态推断，没有当时的响应状态码。
5. 本环境文件 ID 分配规律异常（代次 × 2^48），不能代表普通 NTFS；真实用户机行为需要在真实 NTFS 上另做一轮。
6. `writeConditional` 临时文件名无随机量，同毫秒并发是否可达未验证。
7. 跨卷 / UNC / 网络盘 / ReFS 未验证。

## 11. 生产区冻结核验

| 目录 | 本轮改动 |
|---|---|
| `apps/shell/**` | 无 |
| `apps/server/**` | 无 |
| `packages/**` | 无 |
| `plugins/**` | 无 |
| 既有测试套件 `tests/suites/**` | 无（未降断言、未加 skip/todo） |
| 生产协议与持久化格式 | 无 |
| DR01 已验收实现 | 无 |

新增内容仅限：

- `tools/fs-identity/**`（独立调查脚本，不在生产依赖链）
- `docs/evidence/fs-identity-inv-01/**`（报告与实验日志）

## 12. 最终 Git 状态

### 12.1 提交链

| 项 | 值 |
|---|---|
| 调查分支 | `wip/fs-identity-inv-01` |
| 基线父提交 | `5123e6840452917abfe82e6fdc700f5ab5e0519f`（`wip/ui-f03-b4-04-01-dr01-final-acceptance` 末端） |
| 内容提交（调查全部产物） | `02383b4ba2e8ec077c7b718824919e1a38cab30c`（`02383b4`） |
| 内容提交规模 | 30 files changed, **3857 insertions(+), 0 deletions** |
| 已推送 | `origin/wip/fs-identity-inv-01` == `02383b4` |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| `origin/main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（与本地一致） |
| 工作区 | `git status --porcelain` 为空 |

本文件（以及 `logs/manifest.md` 的最终哈希）由**第二个 docs 提交**回填。遵守任务书"禁止 amend / rebase / merge"，
没有把回填压进 `02383b4`，因此本节的提交 SHA 是**内容提交**的 SHA；回填提交自身的 SHA 只能用
`git log --oneline -2 wip/fs-identity-inv-01` 读取——这是"不改写历史"的必然代价，不是缺项。

### 12.2 改动范围（对基线 `5123e68` 全量 diff）

```console
$ git diff --name-status 5123e68..02383b4 | wc -l
30
$ git diff --name-status 5123e68..02383b4 | cut -f1 | sort -u
A
$ git diff --name-only 5123e68..02383b4 -- apps packages plugins tests | wc -l
0
```

30 个新增文件全部落在 `tools/fs-identity/**`（10 个脚本）与 `docs/evidence/fs-identity-inv-01/**`
（4 份报告 + 13 份实验 JSON + 2 份门禁日志 + `manifest.md`）；§11 的冻结表逐目录为零改动，
上面两条命令是它的可复现证据。

### 12.3 一个入库细节（如实记录）

`.gitignore` 中 `logs/` 规则匹配**任意层级**的 `logs` 目录，`docs/evidence/fs-identity-inv-01/logs/**`
（13 份 JSON、`manifest.md`、2 份 `.log.txt`）默认被忽略。按任务书要求保留 `logs/manifest.md` 原路径，
未修改 `.gitignore`，改用 `git add -f` 强制纳入并已在提交中确认（30 个文件全部入库）。
未修 `.gitignore` 的理由：它属于仓库级配置，改动会波及全体开发者，超出"只读调查"的边界。

同时修正了 `logs/typecheck.log.txt` 末尾多余空行（57 B → 56 B），否则 `git diff --cached --check` 报
`new blank line at EOF`(exit 2)，"`git diff --check` exit 0"这一门禁就不成立。命令行文本一字未改，
`npm run typecheck` 结论不受影响；新哈希已同步进 `manifest.md`。

### 12.4 本轮**没有**做的事

未合并到 `main`；未启动任何修复实施（方案 A/B/C/D 只到设计）；未继续 UI-F03 后续功能；
未宣称风险关闭或工程达到安全发布条件；未降低任何既有断言、未新增 skip/todo、未用延时掩盖。

**最终状态：READY_FOR_GPT_INVESTIGATION_REVIEW**

---

## 13. 勘误（由 FS-IDENTITY-DESIGN-01 追加）

本节**不改动以上任何原文**。原文作为调查过程保留；下列条目已被后续取证修正，
完整论证见 `docs/evidence/fs-identity-design-01/investigation-corrections.md`。

| 编号 | 本报告位置 | 原文要点 | 修正 |
|---|---|---|---|
| C-02 | §5.2、§10.5 | "本环境文件 ID 分配规律异常 / 判别力强于普通 NTFS" | **撤销**。`b08` 三次运行各 300 轮：复用同一记录号（Δ=2^48）为 39/57/49，其余为换新记录（Δ=1）——这正是普通 NTFS 行为。原"600/600 全部 Δ=2^48"无法复现，脚本未入库 |
| C-03 | §5.2 标题与结论 | "删除重建**必然**换身份" | 改为"通常换身份，但不是保证"：序列号只有 16 位，回绕后完整 ID 可重现（算术必然，本轮未观测） |
| C-05 | §2 表（Suite 103 行） | `'none'` "**不可能**是 H01" | 收窄为"H01 不能产生 `'none'`；但能在四元组去重环节产生'迁移计数与记录条数不一致'" |
| C-09 | §5.1 | "约 0.185% 的文件身份不是真实 ID" | 0.185% 是**全体文件**比例；越界样本内部为 37/54 ≈ 68.5%，且按 `1 - 1/ulp` 趋近 100%。`b05v2` 实测 79/100 |
| C-10 | §10.2 | "精度碰撞概率无法估计" | 已可定量：同序列号下合并宽度 = `ulp + 1`（实测 3）。不需要捕获真实碰撞对即可判定风险结构性存在 |
| 新增 | §5.1 | 未说明 `dev` 是什么 | 实测 `dev = 卷序列号`（`0x8eface42` = 2398801474），与系统 `vol` 命令输出一致 |

§3.3 提到的 `2398801474:53480245576860776` 仍是"不安全区间的真实样本"这一判断**不变**；
但当时无法区分 H01/H02 的结论也不变——本轮仍未取得失败瞬间的 BigInt 证据。

本报告的结论边界以本节与勘误文件为准。
