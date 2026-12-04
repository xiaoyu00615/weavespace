# 验证报告（FS-IDENTITY-FIX-02A-R1-FOLLOWUP-VALIDATION）

- 任务性质：**VALIDATION_ONLY**。生产代码与测试由 GPT 在 GitHub 完成；本机只做同步、
  真实 Windows/NTFS 验证、证据核验与日志采集，**未修改任何生产实现或测试**。
- 验证目标：`6cc54c061f9e086325e728cd13f0c2e70a7452bb`
- 验证分支：`wip/fs-identity-fix-02a-r1-followup-validation`（从目标 SHA 新建）
- 环境：Windows 11 25H2 (10.0.26200.9974) / Node v22.22.2 / 临时目录在 C: NTFS
  （详见 `environment.md`）

## 0. 状态：VALIDATION_FAILED

**判据**：任务要求的必跑门禁 `npm run test:p0` 在同一份最终字节上跑了 **7 次，
其中 2 次失败**（run1 失败 2 条、run4 失败 1 条）。失败包含一条**身份风险类**断言：
`P2-01t 删除前源对象被替换：Provider 按 expectedIdentity 拒绝` 实际返回 `MOVED`。

**必须同时说清的三件事**（否则会误判责任）：

1. **本次 followup 提交本身没有引入该失败**。`local-provider.ts` 从基线到目标
   **仅注释变化**，用 `tsc --removeComments` 编译后产物逐字节相同
   （`scope-verification.md` §3，`logs/comment-only-proof.log.txt`）；
   Suite 141 只加强了断言，且 6/6 通过。
2. 该失败落在**本轮未改动**的套件（Suite 89 / 103），且与
   `RISK-FS-IDENTITY-01` 同源：身份仍是 `dev:ino` 的 **number 文本**。
3. 本轮**构造出了真实碰撞**：同一 NTFS 卷上两个同时存在的普通文件，精确 `dev:ino`
   不同而 number 文本相同（5 个文件内命中，三次运行三次复现），用 Provider 公开入口
   可以把 A 的旧身份当作 B 的合法身份，B 被 `MOVED`。见 §5。

因此本报告不把目标 SHA 判为 READY。**没有修改断言、没有规避、没有用重跑覆盖失败**。

## 1. 基线核验

| 项 | 期望 | 实际 | 结论 |
|---|---|---|---|
| 远端分支 `wip/fs-identity-fix-02a-r1-review-followup` | `6cc54c0…` | `6cc54c061f9e086325e728cd13f0c2e70a7452bb` | 一致 |
| 目标提交父提交 | `eb5f11d…` | `eb5f11dfc3ccc3b8d9d4c41b4dd87554d8a93ed3` | 一致 |
| 原始 FOLLOWUP 基线 | `8461332…` | 是目标提交的祖先，落后 2 个提交，无分叉 | 一致 |
| `main` / `origin/main` | `79b99e53…` | 两者均为 `79b99e53ed218e06ece85c49af70d4cd2385ac3a` | 未动 |
| 工作区 / 暂存区 / stash | 干净 | `git status --short` 为空；`git stash list` 为空 | 一致 |
| 验证分支是否已存在 | 不存在 | 本地、远端均不存在（`git branch --list`、`git ls-remote` 均为空） | 一致 |
| 依赖 | 用现有 lockfile | 未执行安装；`node_modules` 已存在；两个 `package-lock.json` 均未被改 | 一致 |

## 2. 专项测试矩阵（每条都是真实进程退出码，不经过管道）

| 套件 | 期望条数 | 实际 tests | pass | fail | **exit** | 日志 |
|---|---|---|---|---|---|---|
| Suite 139 `139-fs-identity-exact` | 53 | 53 | 53 | 0 | **0** | `logs/suite-139.tap.txt` |
| Suite 140 `140-fs-identity-provider-reader` | 19 | 19 | 19 | 0 | **0** | `logs/suite-140.tap.txt` |
| Suite 141 `141-fs-identity-d2-and-provider-reads` | 6 | 6 | 6 | 0 | **0** | `logs/suite-141.tap.txt` |
| Suite 90 `90-s11ux02c03p2r1-trash-provider-safety` | 17 | 17 | 17 | 0 | **0** | `logs/suite-90.tap.txt` |

四项条数与任务给出的预期**完全一致**，全部 0 失败。

## 3. C01：T1-01 逐项核验（真实项目根复制）

用例 `T1-01 真实项目根复制：副本上回收安全停止，原标记逐字节不变`。

| 要求 | 代码位置 | 实测 |
|---|---|---|
| 真实复制项目根 | `await cp(h.root, copyRoot, { recursive: true })`（含 `.weavespace`） | 通过 |
| 精确目录身份不同 | `exactDevIno(join(copyRoot, TRASH_DIR)) !== exactDevIno(join(h.root, TRASH_DIR))` | 通过 |
| 原 marker 与复制 marker 精确身份不同 | `copiedMarkerIdentityBefore !== originalMarkerIdentity` | 通过 |
| 副本回收被拒绝 | `res.status === 'REJECTED'` | 通过 |
| 错误码 | `res.errorCode === 'ERR_TRASH_UNAVAILABLE'` | 通过 |
| 操作前后 marker 字节一致 | `deepEqual(readFileSync(markerPath(copyRoot)), originalMarkerBytes)` | 通过 |
| 操作前后 marker 精确身份一致 | `exactDevIno(markerPath(copyRoot)) === copiedMarkerIdentityBefore` | 通过 |
| 源文件保留 | `readFileSync(join(copyRoot,'b.md')) === '# b.md\n'` | 通过 |
| 既有 payload 保留 | 复制来的 `op-orig-0001/payload` 内容原样 | 通过 |

身份对照全部走 `lstatSync(..., { bigint: true })`（`exactDevIno()`）；
Suite 141 内已无 number `ino` 对照（`grep lstatSync(` 只有两处，均带 `bigint: true`）。

## 4. C02：T1-02 逐项核验（目录树指纹与钩子）

| 要求 | 实现 | 实测 |
|---|---|---|
| 指纹含根与全部普通文件、目录 | `treeFingerprint()` 从 `.weavespace` 根开始递归，根也记一行 | 通过 |
| 拒绝意外符号链接/特殊对象 | `assert.ok(info.isDirectory() \|\| info.isFile())` —— 遇到链接**直接断言失败** | 通过（夹具内无链接） |
| 所有身份用 bigint Stats | `lstatSync(abs, { bigint: true })`，记录 `dev/ino/mode/nlink/size/mtimeNs/ctimeNs` | 通过 |
| 排除 atime | 元数据列表里没有 `atime*` 字段 | 通过 |
| 回收被拒且错误码正确 | `status==='REJECTED'` + `errorCode==='ERR_TRASH_UNAVAILABLE'` | 通过 |
| 源文件保持原样 | `readFileSync(join(copyRoot,'b.md'))==='# b.md\n'` | 通过 |
| 操作前后目录树可观察状态一致 | `before === after` | 通过 |
| 无残留临时文件 | `readdirSync(TRASH_DIR).some(n => n.startsWith('.ws-tmp-')) === false` | 通过 |
| `beforeOwnWriteRename` 调用次数为零 | `faults.beforeOwnWriteRename` 计数器 | 0 |

**如实限定（与任务口径一致）**：指纹相同 + 钩子未到达**不能**证明不存在任何瞬时写入
（例如"写了又删"且未触及该钩子）。用例标题与注释都已按此收窄，报告沿用同一口径。

**覆盖范围提示**：指纹根是 `<copyRoot>/.weavespace`，**不含**项目根下
`.weavespace` 之外的文件；`b.md` 由单独一条断言覆盖。这一点与
`execution-report.md` 里"指纹含根"的表述略有出入（见 `scope-verification.md` §6）。

## 5. C03：兼容缺口——**已用真实文件证实，不只是"可能存在"**

任务要求确认"旧版 `.ws-internal` 与 payload 文本比较仍可能存在 Number 精度碰撞"。
本轮没有靠推断，而是**构造并跑通了**：

### 5.1 现象（`logs/probe-collision-scan.log.txt`）

连续创建 2400 个普通文件，用**生产相同的口径**（默认 number `lstat` 的 `dev:ino` 文本）
去重：只得到 2398 个不同身份，**2 对不同路径共用同一身份文本**。

### 5.2 决定性验证（`logs/probe-collision-proof.log.txt`，三次运行三次命中）

| 文件 | 精确 `dev:ino`（bigint） | number 口径文本 |
|---|---|---|
| `f7.txt` | `2398801474:19421773394877932` | `2398801474:19421773394877932` |
| `f8.txt` | `2398801474:19421773394877933` | `2398801474:19421773394877932` |

- `exactIdentitiesDiffer = true`（相邻 MFT 记录，精确身份不同）
- `identityTextEqual = true`（`identityOf(f7) === identityOf(f8)`）
- 用 `f7` 的旧身份调用 `provider.trashEntry(op, 'f8.txt', staleOfF7)`：
  **`status = MOVED`，`f8.txt` 被搬进 payload，源位置已空**

即：Provider 会把"另一个对象"当成"expectedIdentity 指的那个对象"搬走。
`local-provider.ts:2720` 的
``const sourceIdentity = `${sourceStats.dev}:${sourceStats.ino}`` 与
`local-provider.ts:1166` 的 `objectMatchesIdentity()` 都走这条有损口径。

### 5.3 与本轮 P0 失败的关系（不夸大）

`P2-01t` 的失败形态（"替换后的对象被当成原对象"）与 5.2 完全同型，**但无法证明
就是同一原因**——该用例没有把两个身份打印出来，TAP 里只有 `MOVED` 与 `REJECTED`。
因此本报告只写"同型且同源机制已证实可复现"，不写"已证明 P2-01t 由此引起"。

### 5.4 与历史上 Suite 103 症状的关系

run1 还出现 `R1-B03`（`metadataMigration` 期望 `moved` 实得 `none`）。
这属于 metadata 迁移链（`RISK-FS-IDENTITY-02`），10 次单套件复跑 + 6 次全量复跑均未再出现。
本轮**未**定位到根因，只记录现象与日志。

## 6. 全量 P0（7 次，同一份最终字节）

| run | exit | tests | pass | fail | skipped | todo | 失败用例 |
|---|---|---|---|---|---|---|---|
| 1（**首次**） | **1** | 2631 | 2626 | **2** | 2 | 1 | `R1-B03`、`P2-01t` |
| 2 | 0 | 2631 | 2628 | 0 | 2 | 1 | — |
| 3 | 0 | 2631 | 2628 | 0 | 2 | 1 | — |
| 4 | **1** | 2631 | 2627 | **1** | 2 | 1 | `P2-01t` |
| 5 | 0 | 2631 | 2628 | 0 | 2 | 1 | — |
| 6 | 0 | 2631 | 2628 | 0 | 2 | 1 | — |
| 7 | 0 | 2631 | 2628 | 0 | 2 | 1 | — |

- 总数 2631、skipped 2、todo 1 与任务给的基线**完全一致**；通过的 5 次也与基线
  `2631 / 2628 / 0 / 2 / 1` 完全一致。
- **首次失败已按原样保留**（`logs/p0-run1.log.txt`），未删除、未覆盖、未改断言。
- 3 次失败运行中，`P2-01t` 出现 **2 次**，`R1-B03` 出现 1 次；两者都不在本轮改动范围。
- 三次运行之间源码字节完全未变（`logs/bytes-before-p0.txt` 与 `bytes-after-p0.txt` 相同）。

**对"是否环境导致"的诚实说明**：C: 仅剩 2.28 GB（98.4% 已用），临时目录就在 C:。
低余量是**可能的环境放大因素**，本轮**未做**迁移卷的对照实验（迁移会改变被测路径，
使结果无法与基线比较），因此**不把环境当结论**，只把它列为待排除项。

## 7. 变异矩阵（6 探针）

| 探针 | 预期 | 实际 | exit | 失败用例数 |
|---|---|---|---|---|
| P01 | KILLED | **KILLED** | 1 | 16 |
| P01b | KILLED | **KILLED** | 1 | 5 |
| P02 | KILLED | **KILLED** | 1 | 5 |
| P03 | KILLED | **KILLED** | 1 | 1 |
| P04 | KILLED | **KILLED** | 1 | 2 |
| P05 | SURVIVED（预期） | **SURVIVED** | 0 | 0 |

`killed 5/6, expected-survivors 1, unexpected 0`，脚本 exit 0；每个探针结束都从内存写回
原字节并校验 SHA-256，结束后两文件与开跑前一致（`1919974f…` / `d1bfd342…`）。
自检 6/6、`--dry-run` 6 个 `find` 串唯一。详见 `mutation-review.md`。

## 8. 工程门禁

| 命令 | exit | 备注 |
|---|---|---|
| `npm run typecheck` | **0** | 无诊断（`logs/typecheck.log.txt`） |
| `npm run typecheck:apps` | **0** | shell + server（`logs/typecheck-apps.log.txt`） |
| `npm run build:shell` | **0** | 仅有 chunk >500 kB 的既有告警（`logs/build-shell.log.txt`） |
| `npm run test:p0` | 1 / 0 / 0 / 1 / 0 / 0 / 0 | 见 §6；**首次失败** |
| `git diff --check` | **0** | `logs/freeze-check.log.txt` |

## 9. 冻结核验

- 改动集合（对基线 `8461332`）：`local-provider.ts`（仅注释）、Suite 141（加强断言）、
  2 份新增文档 —— 与 GPT 声明一致。
- `exact-identity.ts` = `3b8fc607…`、`exact-identity-reader.ts` = `1919974f…`（均未变）。
- `apps/**`、`plugins/**`、`project-registry/**`、四个历史证据目录：`git diff` 为空。
- 配置 schema / 持久化格式 / 对外协议：未改（改动集合里没有相关文件）。
- 本轮**未修改**任何生产文件与测试文件；验证分支只新增
  `docs/evidence/fs-identity-fix-02a-r1-followup-validation/**`。

## 10. 已知风险与未完成事项

1. **`RISK-FS-IDENTITY-01` 未关闭，且本轮拿到实证**：number 口径的 `dev:ino` 在真实 NTFS
   上可跨对象碰撞（5 个文件内可构造），足以让"源对象替换"检测失效（§5）。
2. **`RISK-FS-IDENTITY-02` 未关闭**：`R1-B03` 的 `metadataMigration: 'none'` 在首次全量中
   出现一次，未复现（1 次 / 7 次全量、0 次 / 10 次单套件）。
3. **P0 非确定性**：同一份字节 7 次里 2 次失败。在 FIX-02B 之前，P0 不能当作
   "稳定通过"的证据使用。
4. **P05 缺口可自动化检测但当前未检测**：需要"真实碰撞对"夹具（本轮已能稳定造出）。
   这属于改测试，超出 VALIDATION_ONLY，留给 GPT。
5. **文档缺陷 1 处**：`execution-report.md` 称指纹"符号链接记录链接自身身份与目标文本"，
   实际代码是**拒绝**特殊对象。只记录，未改 GPT 文档。
6. **未做**：环境对照（把临时目录迁到 D:）、CI 复核（仓库无 workflow）、FIX-02B、
   历史身份迁移、`wsid1` 切换、合并 PR #2。

## 11. main 状态

`main` = `origin/main` = `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，本轮未做任何改动。
