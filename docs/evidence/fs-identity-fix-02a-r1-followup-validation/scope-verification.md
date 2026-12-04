# 修改范围核验（对照 8461332 → 6cc54c0）

本文件把**GPT 在 GitHub 上做的静态核验**与**Workbuddy 在本机做的实际核验**分开写。
凡是"我实际跑出来"的，都标注命令与产物；凡是我无法独立复核的，明确写"未复核"。

## 1. 目标提交

| 项 | 值 |
|---|---|
| 目标 SHA | `6cc54c061f9e086325e728cd13f0c2e70a7452bb` |
| 直接父提交 | `eb5f11dfc3ccc3b8d9d4c41b4dd87554d8a93ed3` |
| 原始 FOLLOWUP 基线 | `8461332ee2d3f8cdf45f0a1c8f114f9d19ca50ce` |
| 与基线的关系 | `8461332` 是 `6cc54c0` 的祖先，中间恰好 2 个提交（`eb5f11d`、`6cc54c0`） |
| 提交人 / 时间 | `YuJiu <daizy2005@qq.com>` / 2026-12-04 21:16:47 +0800 |
| 提交信息 | `test(fs-identity): complete followup evidence and document legacy limits` |

`git rev-list --left-right --count 8461332...6cc54c0` = `0 2`（基线落后 2，目标领先 2，无分叉）。

## 2. 改动文件清单（实际核验）

`git diff --name-status 8461332..6cc54c0`：

```
A  docs/evidence/fs-identity-fix-02a-r1-followup/closure-addendum.md
A  docs/evidence/fs-identity-fix-02a-r1-followup/execution-report.md
M  packages/storage/local-provider.ts
M  tests/suites/141-fs-identity-d2-and-provider-reads.test.ts
```

只有 4 个文件。新增 2 份文档、修改 1 个生产文件 + 1 个测试文件。

`git diff --stat`：`159 insertions(+), 37 deletions(-)`。

## 3. `local-provider.ts` 是否"仅注释变化"——已用编译产物证明

**方法**（比逐行读 diff 更强）：把两个版本各自放进一棵能编译的 `packages/storage`
源码树，用 `tsc --removeComments` 编译，再逐字节比较生成的 `local-provider.js`。
若注释之外还有任何可执行语句差异，产物必然不同。

**实际结果**（`logs/comment-only-proof.log.txt`）：

| 项 | 值 |
|---|---|
| `cmp` 结果 | `IDENTICAL_AFTER_COMMENT_REMOVAL` |
| 基线产物 | 82520 B，`2c46105d723791183d4419926ab4b1be6dce484e07f4bae81bc51d7fa53da522` |
| 目标产物 | 82520 B，`2c46105d723791183d4419926ab4b1be6dce484e07f4bae81bc51d7fa53da522` |
| 源码字节 | 基线 141200 B → 目标 142152 B（+952 B，全部是注释文本） |

diff 的三个 hunk 全部落在注释块内：

1. `verifyTrashOwnerReadOnly` 上方文档块（`@@ -819,8 +819,15 @@`）；
2. `prepareTrashRoot` 上方文档块（`@@ -1005,14 +1012,16 @@`）；
3. `prepareTrashRoot` 内 `row.identity !== identityText` 前的注释（`@@ -1095,12 +1104,13 @@`）。

**结论**：`local-provider.ts` 的可执行语句与本轮基线逐字节等价。Provider 的运行时行为
不可能因这次提交而改变——这一点是后面判断"P0 失败是否由本次提交引入"的前提。

## 4. 冻结文件（实际核验）

| 文件 / 目录 | 期望 | 实际 | 结论 |
|---|---|---|---|
| `packages/storage/exact-identity.ts` | 冻结 `3b8fc607…` | `3b8fc6075418e8fa082863cf31d0eccd1e8832d8b3a55a644b68f4ffd18ed1df` | 一致 |
| `packages/storage/exact-identity-reader.ts` | 冻结 `1919974f…` | `1919974f2836088465152d2b8f5160ddcfedf1a59be109842845eea201ca07db` | 一致 |
| `apps/**`、`plugins/**`、`packages/project-registry/**` | 零改动 | `git diff --name-status` 为空 | 一致 |
| `docs/evidence/fs-identity-inv-01`、`-design-01`、`-fix-02a`、`-fix-02a-r1` | 历史证据不被覆盖 | `git diff` 为空（只新增 `-fix-02a-r1-followup/`） | 一致 |
| 配置 schema / 持久化格式 / 协议 | 零改动 | 改动集合只有上述 4 个文件 | 一致 |

核验命令与输出见 `logs/freeze-check.log.txt`。

## 5. 测试文件改动（实际核验）

`tests/suites/141-fs-identity-d2-and-provider-reads.test.ts`，`+86 / −17`。逐项看：

| 改动 | 是否改变断言强度 |
|---|---|
| 新增 `exactDevIno()`（`lstatSync(..., { bigint: true })`） | 增强：身份对照从 number `ino` 改为精确 `dev:ino` |
| `T1-01` 四处身份对照改为 `exactDevIno`，并新增"副本 marker 操作前后精确身份一致" | 增强：断言条数增加 |
| `T1-02` 树指纹改为含 `dev/ino/mode/nlink/size/mtimeNs/ctimeNs` 的 bigint 指纹，排除 atime | 增强 |
| `T1-02` 新增错误码、源文件未动、`beforeOwnWriteRename` 调用数为零 | 增强 |
| `T1-02` 用例标题从"不会改动任一字节"改为"前后状态一致且未到达写入 rename 钩子" | 措辞**收窄**（不再声称"零瞬时写入"），断言反而更多 |
| `T1-04` 注释限定为"此真实复制夹具" | 仅注释 |
| 删除 `relative` 导入 | 清理 |

用例总数：基线 6 条 → 目标 6 条（未增删用例，只加强断言）。
本轮实测 6/6 通过（`logs/suite-141.tap.txt`）。

## 6. GPT 静态核验 vs 本机实际核验

| 结论 | GPT 静态声明 | 本机实际核验 | 是否一致 |
|---|---|---|---|
| 只改注释，不改 Provider 可执行语句 | `execution-report.md` §R1-02、`closure-addendum.md` 第 8 条 | `tsc --removeComments` 产物逐字节相同 | **一致（已独立证明）** |
| `exact-identity.ts` / `exact-identity-reader.ts` 未改 | 声明未改 | SHA-256 与冻结值一致 | 一致 |
| 未改 Host/Shell/协议/schema | 声明未改 | 改动集合只有 4 个文件 | 一致 |
| 历史证据日志未被覆盖 | 声明保留 | `git diff` 对四个历史证据目录为空 | 一致 |
| 未把未执行的门禁写成 PASS | `execution-report.md` §验证状态 全部 `NOT RUN` | 确认：该文件确实没有写任何 PASS | 一致 |
| T1-02 指纹"符号链接记录链接自身身份与目标文本，不跟随目标" | `execution-report.md` §R1-01 T1-02 第 4 条 | **实际代码相反**：`assert.ok(info.isDirectory() \|\| info.isFile())`，遇到链接/特殊对象直接**断言失败**；`closure-addendum.md` 第 6 条也写的是"拒绝特殊对象" | **不一致（文档缺陷）** |
| T1-02 指纹覆盖"根" | 表述为"根 `.weavespace` 本身" | 实际指纹根是 `<copyRoot>/.weavespace`，**不含项目根下 `.weavespace` 之外的文件**；`b.md` 由单独断言覆盖 | 表述可接受，但覆盖范围比字面窄 |

上面两条不一致属于**文档表述问题**，不影响可执行代码与断言；本轮只记录，不改 GPT 的文档。

## 7. 我**没有**复核的项

- GPT 在 GitHub 上做过"逐项逆替换得到上一提交的两个文件原文"的静态检查——该过程在外部
  环境完成，本机无法复核，只能复核其结果（即上面的产物等价性）。
- PR #2 的评审状态、Issue #1 的正文——本轮未读取 GitHub API。
- 两次被取消的 CI 运行的具体内容——仓库树内没有 `.github/workflows`，无法本地复核。
