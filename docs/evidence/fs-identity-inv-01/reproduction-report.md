# 复现报告（FS-IDENTITY-INV-01 / 阶段 B）

> 所有实验只使用独立临时目录（`%TEMP%\ws-*`），未对任何用户项目目录执行删除、替换或破坏性操作。
> 基线：`5123e6840452917abfe82e6fdc700f5ab5e0519f`。生产代码零修改。
> 每次实验独立 `runId`，原始 JSON 见 `logs/`，清单元数据（字节数 + SHA-256）见 `logs/manifest.md`。

## 1. 环境

| 项 | 值 | 来源 |
|---|---|---|
| OS | Windows 10.0.26200.9974（x64） | `logs/env-20261204T121525.json` |
| Node.js | v22.22.2 | 同上 |
| 临时卷 | C:，NTFS，卷序列号 `0x8eface42`（= dev `2398801474`） | `fsutil fsinfo volumeinfo C:` |
| 仓库卷 | D:，NTFS，dev `1754858869` | 同上 |
| 临时目录与仓库同卷 | **否** | 同上 |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp` | 同上 |
| Git 基线 / main | `5123e68` / `79b99e53` | 同上 |

### 1.1 第一次 B05 全部 503 —— 实验夹具错误，不是产品缺陷

首轮 B05（`logs/b05-2026-12-04T04-08-50-253Z-fba9638f.json`）30/30 全部 503。原因：`os.tmpdir()` 返回 8.3 短路径 `C:\Users\ADMINI~1\...`，`inspectProjectRoot` 因此把项目标成 `UNAVAILABLE`。

按仓库既有约定把 `TEMP/TMPDIR/TMP` 设为长路径后，同一脚本 30/30、200/200 全部 200。**该失败与身份机制无关**，保留原始日志是为了不掩盖夹具错误。

## 2. 实验方法与结果

### B01 数值精度（`tools/fs-identity/b01-precision.mjs`）

同一个真实文件，六种入口：`lstat` / `lstat{bigint}` / `stat` / `stat{bigint}` / `handle.stat()` / `handle.stat{bigint}`。

结果（`logs/b01-2026-12-04T03-57-14-528Z-8babbdb0.json`）：

| 项 | 结果 |
|---|---|
| 六种入口给出的 `dev`/`ino` 十进制值 | **完全一致** |
| Provider `identityOf` 输出 | 与六种入口一致 |
| `ino` 是否超过 `MAX_SAFE_INTEGER`（该样本） | 否（`2814749768944086`） |
| 是否观察到精度损失 | 该单样本没有 |

单样本"没有损失"不能推出"机制不存在"——该样本的 `ino` 恰好落在安全区间。B01b 才是判据。

### B01b 真实文件 ID 精度碰撞扫描（`tools/fs-identity/b01b-collision-scan.mjs`）

在独立临时目录连续创建 **20000 个真实文件**，逐个记录 BigInt 与 number 两种身份，按 `String(number)` 分组。

结果（`logs/b01b-2026-12-04T04-13-35-884Z-7b86ed16.json`；另有一次独立运行 `logs/b01b-2026-12-04T04-02-42-432Z-fff291b1.json`，结论相同）：

| 指标 | 值 |
|---|---|
| 创建文件数 | 20000 |
| `ino` 超过 `MAX_SAFE_INTEGER` | **54**（0.27%） |
| `String(number)` ≠ BigInt 精确值 | **37**（0.185%） |
| 不同 number 值的个数 | 20000（无重复） |
| **碰撞组数（两个不同 BigInt → 同一 number）** | **0** |
| 观测到的代次范围 | 2 ~ 457 |

真实精度损失样本（全部来自真实文件，非构造）：

| 文件 | BigInt 精确值 | Provider 实际值 | 偏差 |
|---|---|---|---|
| `f2300.md` | 14355223814084013 | 14355223814084012 | −1 |
| `f2354.md` | 17451448557901283 | 17451448557901284 | +1 |
| `f3224.md` | 128634064358607432 | 128634064358607420 | −12 |
| `f26.md` | 88946092642404940 | 88946092642404940 | 0（恰可表示） |

**结论（只到这里）**：Provider 使用的 number Stats 在真实文件上确实会丢低位，约 1/540 个文件受影响。**本轮没有捕获到"两个不同 BigInt 映射到同一个 number"的真实样本**，因此不能宣称"已复现精度碰撞"。

### B02 删除重建（`tools/fs-identity/b02-delete-recreate.mjs`）

每轮：create → 读身份 → unlink → 同名 recreate → 读身份。分类用 BigInt 判真相、number 判 Provider 视角。

两次运行：

| runId | 轮次 | BigInt 不同 + number 不同 | BigInt 不同 + number 相同 | BigInt 相同（文件系统复用） | 异常 |
|---|---|---|---|---|---|
| `...affdab07` | 2000 | 2000 | 0 | 0 | 0 |
| `...e8902a17` | 300 | 300 | 0 | 0 | 0 |

另做 600 轮增量探测（内联脚本，未单独入库，结论记录于此）：**每一轮 `ino` 增量都恰好是 `281474976710656` = 2^48**，即"重建"必然换一个身份代次，从未回落到同一计数。

**结论**：在当前环境，删除重建**总是**产生不同身份（BigInt 层面就不同）。本环境无法复现 Suite 89 `P2-01t` 的 `MOVED`。

### B03 保存替换（`tools/fs-identity/b03-save-replace.mjs`）

复现 Suite 86 `R1-02c` 的生产路径：`writeConditional` → 临时文件 → `rename` → `committedIdentity`；`faults.afterCommit` 内删除并重建同名文件；再读当前路径身份。

150 轮（`logs/b03-2026-12-04T04-05-53-572Z-3d6e1b19.json`）：

| 指标 | 值 |
|---|---|
| 提交身份 ≠ 磁盘身份（正确判定） | **150 / 150** |
| 提交身份 = 磁盘身份（错误判定） | 0 |
| 其中 BigInt 也相同（文件系统复用） | 0 |
| 其中仅 number 相同（精度碰撞） | 0 |

**结论**：未复现 `R1-02c`。

### B04 回收对象替换（`tools/fs-identity/b04-trash-replace.mjs`）

复现 Suite 89 `P2-01t`：`identityOf` → unlink → 同名 recreate → `trashEntry(stale)`。

150 轮（`logs/b04-2026-12-04T04-05-57-859Z-43e79283.json`）：

| 指标 | 值 |
|---|---|
| `REJECTED` / `ERR_ENTRY_SOURCE_CHANGED`（正确） | **150 / 150** |
| `MOVED`（误把替换对象搬走） | 0 |
| `UNKNOWN` | 0 |

**结论**：未复现 `P2-01t` 的破坏性误判。

### B05 元数据迁移（`tools/fs-identity/b05-metadata-migrate.mjs`）

复现 Suite 103 `R1-B03` 的**完整 Host 路径**：真实 `createShellServer` + 真实 `FileProjectStore` + 真实 `LocalProvider` + 真实 HTTP；顺序与用例一致（标注 X → 回收 X → 标注 Y → 移动 Y→X）。

两次有效运行（长路径 TEMP）：

| runId | 迭代 | 失败 | 观察 |
|---|---|---|---|
| `...dd5e857b` | 30 | 0 | 全部 `metadataMigration='moved'`、`metadataMoved=1`、目标路径 2 条记录 |
| `...66c79f29` | 200 | 0 | 同上 |

其中一次迭代的完整事实（`...66c79f29` 第 0 条）：

```
recordYIdentity            = 2398801474:13229323907238474
yIdentityAfterMoveOnDisk   = 2398801474:13229323907238474
recordYEqualsDiskAfterMove = true
metadataMigration          = moved
aliasesAtX                 = ["X 的历史", "Y 的标注"]
recordCountAtX             = 2
```

**结论**：未复现 `R1-B03` 的 `'none'`。230 次迭代里，"记录身份 == 移动后目标身份"始终成立，`commitMetadataRelocate` 的 key 也始终命中。

同时记录到一个生产事实：`recordYIdentity` 是 **number 舍入后**的值。B05 可见的 6 条样本里有 4 条与 BigInt 精确值相差 1~3（例如 `...70440` vs `...70439`、`...22090` vs `...22087`）。也就是说，**配置里长期保存的身份，本身就可能不是磁盘对象的真实 ID**。

### B06 对象连续性（`tools/fs-identity/b06-continuity.mjs`）

`logs/b06-2026-12-04T04-12-54-840Z-2a3566d0.json`：

| 场景 | 身份是否保持 | 说明 |
|---|---|---|
| 连续两次读取同一对象 | 保持 | 读取稳定 |
| 原地内容覆盖（`writeFile` 同路径） | 保持 | 非原子替换 |
| 同目录 rename | 保持 | |
| 同卷跨目录 move | 保持 | |
| 删除后同名重建 | **改变** | 本环境换代次（Δ=2^48） |
| 临时文件 + rename 原子替换 | **目标身份 = 临时文件身份**，且 ≠ 旧对象 | `writeConditional` 的提交语义 |
| 硬链接 | 两个路径身份相同 | 正确语义（同一对象两个目录项） |
| 符号链接 | `lstat` 不跟随（链接自身身份），`stat` 跟随（目标身份） | Provider 用 `lstat`，符合"链接是一行"的契约 |
| 句柄打开时 rename | 保持 | Windows 允许，身份不变 |
| 排他占位被删除后重建 | **改变** | 占位归属判定依赖这一点 |

**这张表是"身份相等能证明什么"的边界**：身份相等能排除"删除后重建"和"原子替换"，但**不能**排除"同一对象的另一个硬链接"（那本来就是同一个对象），也**不能**排除"编号被复用"（见 §3）。

### B07 并发与负载（`tools/fs-identity/b07-concurrency.mjs`）

`logs/b07-2026-12-04T04-12-55-276Z-6a5b6688.json`：

| 并发度 | 轮次 | 耗时 | 活跃文件身份重复 | 重建被判同一对象 |
|---|---|---|---|---|
| 1 | 200 | 1351 ms | 0 | 0 |
| 4 | 200 | 543 ms | 0 | 0 |
| 16 | 400 | 1339 ms | 0 | 0 |

**结论**：本组对照里并发既不是必要条件，也不是放大因素。**不能**据此说"并发无关"——只说明"在这三组负载下，身份分配没有因并发而变化"。生产代码的事务级并发语义属于另一层，不在本实验范围。

## 3. 三个历史失败的独立证据（复核，不重跑）

| 风险 | 用例 | 声明行 | 失败断言行 | 期望 | 实际 | 证据 |
|---|---|---|---|---|---|---|
| RISK-FS-IDENTITY-01 | Suite 89 `P2-01t` | `tests/suites/89-...:330` | `:345` | `REJECTED` | `MOVED` | `docs/evidence/ui-f03-b4-r4-01-dr01/logs-int01/p0-run2-failure-excerpt.txt` |
| RISK-FS-IDENTITY-02 | Suite 103 `R1-B03` | `tests/suites/103-...:532` | `:548` | `'moved'` | `'none'` | `docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4-r3/p0-identity-flake-excerpt.txt` |
| Suite 86 关联观察 | `R1-02c` | `tests/suites/86-...:426` | `:454` | 不相等 | 相等 | `docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e5-r1/p0-r1-1.log.txt:13857-13858`；值 `2398801474:53480245576860776` |

三个失败分两类，**不能合并**：

- **"应当不同却相同"**（Suite 89、Suite 86）：身份串相同，说明两个对象没有被区分开。可能是 H01（精度碰撞）或 H02（文件系统复用同一个 ID）。
- **"应当相同却不同"**（Suite 103）：`'none'` 是**漏迁移**，方向相反。精度碰撞只会让"不同"变成"相同"，**不会**让"相同"变成"不同"。所以 Suite 103 的根因不可能是 H01；它更可能是 H06（历史记录绑定/迁移判定），或者上游"标注根本没写进去"（见 §4）。

### 3.1 为什么历史日志无法区分 H01 与 H02

`p0-r1-1.log.txt` 里能看到的只有 `expected/actual` 两个字符串。**代码在比较之前就把 BigInt 转成了 number**，日志里没有任何 BigInt 值。因此：

- 若两个对象真的被文件系统分配了同一个 `ino` → 字符串相同；
- 若两个 `ino` 不同但落在同一个 double 舍入桶里 → 字符串也相同。

两者的日志形状**完全一样**。本轮据此把"日志能证明的"和"需要新证据才能证明的"分开，而不是替历史结论补一个根因。

## 4. Suite 103 `'none'` 的分支分析（静态，未复现）

`metadataMigration='none'` 只有一个来源：`verified` 为空（`server.ts:3030-3050`），即对每条候选记录都有

```
now === null  ||  now !== record.identity
```

其中 `to` 是移动后的目标路径。按生产实现，可能的分支只有三种：

| 分支 | 触发条件 | 与本轮实验的关系 |
|---|---|---|
| B-1 目标路径读取为 null | 移动成功后目标又消失（外部删除） | 未复现；B05 中 230/230 目标都存在 |
| B-2 目标身份 ≠ 记录身份 | 移动改变了对象身份，或记录身份不是该对象 | 未复现；B06 证明同卷 rename **保持**身份 |
| B-3 候选集合为空 | `record.rootToken` 不匹配，或 Y 的记录根本没写进去 | **静态上最可疑**：用例对 `ctx.set(..., anchorY)` 的返回值没有断言；若该请求 409（锚不匹配），记录不存在，后续 `'none'` 与最终"只剩 1 条记录"会同时成立 |

B-3 的含义很重要：**它会把一个"上游写入失败"伪装成"身份机制失效"**。本轮无法从历史日志判断当时 `setY` 的状态码（日志只保留失败断言），因此把它标为"有支持证据但未充分证明"，并在修复方案里要求补"中间状态可观测"。

## 5. 当前环境的能力边界（必须随结论一起读）

1. **本环境的文件 ID 分配规律与 NTFS 文件引用号语义不符**：实测 `ino` 呈 `代次 × 2^48 + 计数` 结构，删除重建必然换代次（600/600）。普通 NTFS 上"删除后重建常复用同一 MFT 记录、只递增 sequence"的行为，在本环境**观测不到**。因此：
   - 本环境对"删除重建"的判别能力**强于**普通 NTFS；
   - 本环境未复现，**不能**推出普通 NTFS 用户机不会发生。
2. **`dev` 恒为 `2398801474`**：所有比较都在同一卷内，跨卷/UNC/网络盘的行为未验证。
3. **未捕获精度碰撞对**：0/20000。真实碰撞概率无法从本样本估计（观察到 0 次不代表概率为 0）。
4. **未做真实用户项目目录实验**（按任务书禁止），也未做多进程/多机共享目录实验。
5. **未验证 `writeConditional` 临时文件命名在同毫秒并发下的行为**（`local-provider.ts:1615` 无随机量），记为待验证项。

## 6. 脚本清单

| 脚本 | 作用 |
|---|---|
| `tools/fs-identity/lib.mjs` | 公共库：runId、临时目录、六入口身份描述、JSON 写出 |
| `tools/fs-identity/env-probe.mjs` | 环境与 Git 基线快照 |
| `tools/fs-identity/b01-precision.mjs` | B01 单对象多入口精度 |
| `tools/fs-identity/b01b-collision-scan.mjs` | B01b 2 万文件精度损失/碰撞扫描 |
| `tools/fs-identity/b02-delete-recreate.mjs` | B02 删除重建分类统计 |
| `tools/fs-identity/b03-save-replace.mjs` | B03 保存替换（Suite 86 路径） |
| `tools/fs-identity/b04-trash-replace.mjs` | B04 回收替换（Suite 89 路径） |
| `tools/fs-identity/b05-metadata-migrate.mjs` | B05 元数据迁移（Suite 103 路径，真实 Host） |
| `tools/fs-identity/b06-continuity.mjs` | B06 对象连续性 |
| `tools/fs-identity/b07-concurrency.mjs` | B07 并发对照 |

脚本只被 `node tools/fs-identity/*.mjs` 直接执行，不被 `package.json`、`apps/**`、`packages/**` 引用，不进入生产依赖链。

---

## 7. 勘误与修正实验（由 FS-IDENTITY-DESIGN-01 追加）

原文与原始日志**全部保留**。以下四组实验（`b03v2` / `b04v2` / `b05v2` / `b08` / `b09`）
修正了本文若干方法学缺陷，完整论证见
`docs/evidence/fs-identity-design-01/investigation-corrections.md`。

| 编号 | 本文位置 | 问题 | 修正实验与结论 |
|---|---|---|---|
| C-06 | §2 B03 | 未先要求 `status === 'COMMITTED'`；`undefined !== diskIdentity` 会被算成"正确识别替换"（假阳性）；且未记录提交对象的精确身份 | `b03-save-replace-v2.mjs`：150/150 可判定，正常保存证据=磁盘 150/150，替换识别 150/150，未识别 0。v1 的 150/150 结论"恰好"成立但方法不可依赖 |
| C-07 | §2 B04 | 只数 `REJECTED`，别的原因（占位被占/路径越界/IO）都算"正确识别" | `b04-trash-replace-v2.mjs`：要求"拒绝 + `ERR_ENTRY_SOURCE_CHANGED` + 替换对象仍在 + 正文逐字节未变 + 无 payload"五条同时成立 → 150/150 |
| C-08 | §2 B05 | 未断言前置请求成功、未确认记录真实存在、未复算候选/去重链 | `b05-metadata-migrate-v2.mjs`：100 轮全 200、记录真实存在 100、复算与响应一致 100、失败 0；另加 `setY` 被 409 拒绝的夹具，证明 `'none'` 可由"上游未落库"产生（**夹具验证，非历史复现**） |
| C-02 | §5.1 | "分配规律与 NTFS 语义不符" | `b08-ntfs-layout.mjs`：`ino` 可分解为"高 16 位序列号 + 低 48 位记录号"，三次运行自洽；重建时复用记录号 39/57/49 次（Δ=2^48），其余换新记录（Δ=1）→ 与普通 NTFS 一致，原判断撤销 |
| 新增 | §5.1 第 2 项 | 未说明 `dev` 语义 | `dev` 即卷序列号（`0x8eface42`，与系统 `vol` 输出一致） |
| C-09 | §2 B01b | `37/20000` 的分母是全体文件 | 越界样本内部为 37/54 ≈ 68.5%；`b05v2` 100 轮实测 79/100 的对象 number 身份 ≠ BigInt 身份 |

### 7.1 三条仍然成立的结论

1. 三个历史失败在本环境**均未复现**（这一结论未被修正实验推翻）；
2. 历史日志**无法**区分 H01 与 H02（日志里没有 BigInt）；
3. 未捕获"两个真实文件拥有同一 Number 身份"的样本（本轮 0/8000）。

### 7.2 一条被加强的结论

INV-01 说"精度碰撞概率不可估"。本轮把它变成结构性结论：在同一序列号下，
一旦身份值越过 `2^53`，**连续 3 个记录号**（ulp=2 时）就会得到同一个 Number
（`b09` 扫描 512 个记录号 → 257 个不同 Number、128 个合并桶、最大桶 3）。
这意味着碰撞不需要罕见巧合，只需要"两个对象的序列号相同且记录号相邻"。

### 7.3 一条被撤销的结论

"本环境对删除重建的判别能力强于普通 NTFS" —— **撤销**。
本机行为与普通 NTFS 一致；未复现只能归因于"没撞上"（序列号尚未回绕、越界样本太少），
不能归因于"环境不同"。
