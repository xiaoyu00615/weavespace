# 证据清单（FS-IDENTITY-DESIGN-01）

> 字节数与 SHA-256 均按文件**原始字节**计算，未做清洗或换行转换。
> 已实测 `git cat-file -p :<path>` 取出的 blob 与工作区字节相同，故本表可离线复核；
> 但仓库 `core.autocrlf=true`，重新 checkout 后文本文件变 CRLF，届时哈希不再匹配——复核请走 `git show`。
> 所有实验只用独立临时目录；同一实验的多个 runId 分别保留，**未覆盖任何 INV-01 原始日志**。

## 1. 环境

| 项 | 值 |
|---|---|
| 采集时间 | 2026-12-04（UTC 04:50–05:03） |
| OS | Windows 10.0.26200.9974（x64） |
| Node.js | v22.22.2 |
| 临时卷 | C: / NTFS / 卷序列号 `0x8eface42` = dev `2398801474`（`b08` 实测 matches=true） |
| 仓库卷 | D: / NTFS / dev `1754858869` |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp`（**必须**长路径，8.3 短路径会让项目判 UNAVAILABLE） |
| Git 基线 | `1df480e0a17bd9d5614805beb9039a6d845784cf` |
| 设计分支 | `wip/fs-identity-design-01` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |

复现命令（三个环境变量必须**分别赋值**，`export A=B=C` 在 bash 里只会把 `B=C` 赋给 `A`）：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"
export TMP="$TEMP"
node tools/fs-identity/b08-ntfs-layout.mjs 2000 300
node tools/fs-identity/b09-number-metrics.mjs 8000
node tools/fs-identity/b03-save-replace-v2.mjs 150
node tools/fs-identity/b04-trash-replace-v2.mjs 150
node tools/fs-identity/b05-metadata-migrate-v2.mjs 100
```

## 2. 实验目录与替代关系

| 实验 | 脚本 | 规模 | 结论 | 与 INV-01 的关系 |
|---|---|---|---|---|
| B08 NTFS 布局 | `b08-ntfs-layout.mjs` | 3 次 × （2000 新文件 + 300 轮重建） | `ino` = 高 16 位序列号 + 低 48 位记录号；重建时"复用记录号"39/57/49 次、"换新记录"其余；`dev` = 卷序列号 | **新增**，用于修正 C-02/C-03 |
| B09 数值双指标 | `b09-number-metrics.mjs` | 2 次 × 8000 文件 + 4 组数学构造 | `valueDistorted` 与 `stringDistorted` 各 1/8000、不一致 0；构造证明同序列号下合并宽度 3 | **新增**，用于修正 C-09/C-10 |
| B03-v2 保存替换 | `b03-save-replace-v2.mjs` | 150 轮 | 可判定 150/150；正常证据=磁盘 150/150；替换识别 150/150；未识别 0 | **替代** `b03-save-replace.mjs`（v1 保留） |
| B04-v2 回收替换 | `b04-trash-replace-v2.mjs` | 150 轮 | 五条全成立的拒绝 150/150；其他原因 0；`MOVED` 0 | **替代** `b04-trash-replace.mjs`（v1 保留） |
| B05-v2 元数据迁移 | `b05-metadata-migrate-v2.mjs` | 100 轮正常 + 3 轮夹具 | 正常：全 200、记录真实存在、复算一致、失败 0、79/100 迁移发生在舍入身份上；夹具：`setY` 409 → `'none'` 且只剩 1 条 | **替代** `b05-metadata-migrate.mjs`（v1 保留） |

> **v1 未被删除的原因**：INV-01 的证据链引用了它们的输出（`b03-…3d6e1b19.json` 等）。
> 删除脚本会让那份证据无法复核。v1 的**结论**已被 v2 取代，脚本本身保留。

### 2.1 四份被保留的失败运行（三类原因）

> 数量上要说清：`b08` 失败 **2 次**、`b09` 失败 **1 次**、`b05v2` 失败 **1 次**，
> 共 **4 份**日志、**3 类**原因。不合并成"两次 `b08`"是因为两次的**失败形态不同**：
> 第一份 `fsutilSerialNumber` 直接记下了 `fsutil` 的报错字符串、`matches` 为 `null`；
> 第二份已经把 `serialNumberSource` 拆成独立字段，但**两个来源都返回 `null`**——
> 也就是说"加一个 fallback"这个动作本身不足以取到值，第三版才从 `cmd /c vol C:` 取到 `8eface42`、`matches: true`。
> 三份的 `dev` 完全一致（`2398801474` / `0x8eface42`），差异只在"能不能证明它就是卷序列号"。

| 日志 | 失败原因 | 为什么保留 |
|---|---|---|
| `b08-…88ae8095.json` | 卷序列号取不到（`fsutil` 在该环境调用失败），`volume.matches = null` | 其余数据（位段分解、重建统计）有效；保留可见"取不到"与"取到了"的区别 |
| `b08-…32ae0328.json` | 已加上 `vol` fallback，但两个来源都返回 `null`（`fsutilSerialNumber` 与 `serialNumberSource` 均为 null，`matches` 为 null） | 证明"加 fallback"不等于"能取到"。**日志本身没有记下第二版究竟卡在哪一处**（`latin1` 编码、正则形状、根路径尾随反斜杠三者之一是修好才通的），所以只能确定"第三版才三方一致"，不能反推第二版的具体缺陷——这类"看着改了却没生效"的中间态保留下来，正是为了不把推断写成事实 |
| `b09-…b8d5a8f1.json` | 构造 2 选错了奇偶对（`recA=1837758`/`recB=1837759` 在 ulp=2 下落到不同 double），得出 `numberEqual=false` | 说明"写一个相邻对"不够，必须**扫描**一段记录号才能看到合并桶；这个错误正是下一版改成扫描的原因 |
| `b05v2-…d88c444e.json` | 复算用了**移动后**的配置筛候选，必然为空 → 20/20 与响应矛盾 | 证明"复算链与生产实现同构"本身需要证据，不能假设 |

## 3. 原始日志（10 份）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `b03v2-2026-12-04T04-59-17-765Z-2b3779dd.json` | 1528 | `d800429fd0b20d31b2b451b44dd3331ff3206aa5ecf65174735c51715fc881cf` |
| `b04v2-2026-12-04T04-59-21-440Z-6f81cddc.json` | 1049 | `de9d3fd9a62729192577b24726c6081c0cd1f5401f1eebdd76225757e9e860db` |
| `b05v2-2026-12-04T05-01-22-695Z-d88c444e.json` | 8854 | `219e51177f4d627340b28ab32f267806dfdee81deec2b5a32a08e828777c289f` |
| `b05v2-2026-12-04T05-02-30-797Z-e227dbda.json` | 9600 | `18482d2a7fff762c955fb73fb9144b50d84e4132a88e705cc345bb59ab765ad9` |
| `b05v2-2026-12-04T05-02-46-051Z-a49eb9ff.json` | 9605 | `3484b26d1ea0c29fce404ed9cf47c7a6d36c7e9d2a63049070c79bfb05cf164d` |
| `b08-2026-12-04T04-50-35-209Z-88ae8095.json` | 9287 | `e5e00c987a32f899d127b026b4c69984cc6072396f4c358833cd58328dd9294b` |
| `b08-2026-12-04T04-54-46-134Z-32ae0328.json` | 9345 | `1b899fb48a92c88b1cec3556ed87243b9453144814bacf19db2e6561751d9f9a` |
| `b08-2026-12-04T04-56-27-638Z-25950a38.json` | 9493 | `2c79d44433477f2fcf963849e13459282cba85cd66a81fe692abab2d9a2d9fec` |
| `b09-2026-12-04T04-54-52-589Z-b8d5a8f1.json` | 3710 | `444212250293ff9c3ee363a22fe6e9805086ea5c26f67148a0a992987725c6ba` |
| `b09-2026-12-04T04-56-35-824Z-e076605a.json` | 4519 | `650cfa935a355f441d3432a8417d2cd579fd9b951b3a0c7f84bc3cb1e669ea79` |

INV-01 的 13 份日志**未被修改、未被覆盖、未重命名**，仍在
`docs/evidence/fs-identity-inv-01/logs/`，哈希见其 `manifest.md`。

## 4. 调查脚本（15 个）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `tools/fs-identity/b01-precision.mjs` | 3121 | `af13340584f6c4ac337cd4b7142886813549ace4ea6557f5e12a35de7624a460` |
| `tools/fs-identity/b01b-collision-scan.mjs` | 3443 | `d4782fc714378c205772acf0f15e83f057a59edf1683b2a5307d5d220635a636` |
| `tools/fs-identity/b02-delete-recreate.mjs` | 4100 | `8e353046f23d97c4fed46c6753532adc0c1013227caf39620155a007803fe5ad` |
| `tools/fs-identity/b03-save-replace-v2.mjs` | 7446 | `f3ff5819cb150511e3e7bae5f490376f1f36b316db2fd5c16b7e50814189ceed` |
| `tools/fs-identity/b03-save-replace.mjs` | 4223 | `c5c10b445f93ee35be1feb72547235689f9d109451e2b2b82200d06f28e74337` |
| `tools/fs-identity/b04-trash-replace-v2.mjs` | 5429 | `301be4b1fdac5f776eed1266c260b604f62c4a4103d2355ee3d1245a1faf4b56` |
| `tools/fs-identity/b04-trash-replace.mjs` | 3437 | `7e1d42b898ef2f25a19d3fd8ca5e976bca1ecf52f61797655e41f9ea7f5e9164` |
| `tools/fs-identity/b05-metadata-migrate-v2.mjs` | 14505 | `bad9a179f9400c30aaa607fe075d3b0f8132ff1e0059f66bcfcb17335c677eec` |
| `tools/fs-identity/b05-metadata-migrate.mjs` | 7015 | `a0a08207ad5c45bb14cefc935428d81d19dcfd996c3a72e8e78cea6f62b40c9f` |
| `tools/fs-identity/b06-continuity.mjs` | 6065 | `48a04d303870cc8f6d6d792b9abc6ba7a2a792c7c87154b851e4a77f53f3d78e` |
| `tools/fs-identity/b07-concurrency.mjs` | 3300 | `e6123b1502b50d538ebb1d7d11db3d6b4f9c7d90e7f7b02bd8d4e7e1c1c2cc70` |
| `tools/fs-identity/b08-ntfs-layout.mjs` | 7868 | `0364141eacd5ef33a447065ae056737176b904dab6f0503998a443f2fdb56dbd` |
| `tools/fs-identity/b09-number-metrics.mjs` | 9604 | `8e3ab2c9f13bc3843c0bd59e6a6a107f24bce2041a70669f33c83330ac7aede0` |
| `tools/fs-identity/env-probe.mjs` | 2511 | `c50a3221611795c579cc3bddea31a1b9e7131ff72fea50989189c6c25c168c70` |
| `tools/fs-identity/lib.mjs` | 3270 | `461cc4e0f44b6f29d7bd5fe0d274f62ce0479769bbcee3481fcaabac0820fdb1` |

五个新增脚本（`b03/b04/b05` 的 v2、`b08`、`b09`）只被 `node` 直接执行；
`package.json`、`apps/**`、`packages/**` 均不引用，不进入生产依赖链。

## 5. 文档（6 份）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `investigation-corrections.md` | 27833 | `07680185b435cd2f6d3dc3c1deafe64daeaa488527ce49a12b2ceca51c4ae12a` |
| `exact-identity-contract.md` | 15969 | `1c2e1f726db27f53c641b7faf52b81d6283de68fd614c7b517a6ad411e2bebd0` |
| `identity-eligibility-matrix.md` | 20378 | `5fc78a94066e306d454cb3ec13b9ddd8577a8c6087a70e7b0a8bdc565eb59e72` |
| `legacy-compatibility-and-migration.md` | 14829 | `4ff1460a02602d72b85bb00c1632c130521bfc8813c887c176c0e24c7b72cad6` |
| `transaction-and-platform-safety.md` | 14580 | `773424f53e9f03e6587427f02b070d36ce5e6016d9ce93a5f71f6706ec5c5562` |
| `implementation-plan.md` | 17632 | `a7757752e86c34920fcb45d574654f5b2b353dd301f9cfd54e14436f33555b39` |

若报告在提交后又被编辑（例如回填最终 SHA），以 `git show` 为准；本表会被下一次提交同步。

## 6. 对 INV-01 证据的影响

| 动作 | 对象 | 是否违反"不覆盖原始失败日志" |
|---|---|---|
| 追加勘误节 | `investigation-report.md` §13、`reproduction-report.md` §7、`identity-consumer-matrix.md` 附录 | **否**。原文一字未删，只在文末追加 |
| 更新报告哈希 | `docs/evidence/fs-identity-inv-01/logs/manifest.md` §5 | 否。这是"指纹清单"，随内容变化必须同步 |
| 新增脚本 | `tools/fs-identity/{b03,b04,b05}*v2*`、`b08`、`b09` | 否。v1 脚本与日志原样保留 |
| 未做 | 删除/重命名/覆盖任何 INV-01 日志、修改任何 INV-01 结论原文 | — |

## 7. 门禁

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | **exit 0**，见 §7.1 |
| `npm run typecheck:apps` | **exit 0**，见 §7.1 |
| `npm run test:p0`（全量 2553 项，含 86/89/103） | **pass 2550 / fail 0 / skipped 2 / todo 1**，见 §7.1 |
| `git diff --check` | **exit 0**，见 §7.1 |
| `git diff --stat -- apps packages plugins tests` | **空**，见 §7.2 |

> 原计划的"Suite 86 + 89 + 103 合并装载"不可执行：`tests/run-all.ts` 不解析 argv 筛选，
> 改跑全量 `test:p0`（强于原计划，且不触碰冻结的 `tests/**`）。理由见 §7.1 末段。

### 7.1 实际输出

运行前置（三个环境变量**分别**赋值，全部长路径）：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"
export TMP="$TEMP"
```

| 命令 | 退出码 | 关键输出 | 日志 |
|---|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json`，无诊断 | `gate-typecheck.log.txt`（74 B） |
| `npm run typecheck:apps` | 0 | shell 与 server 各 `tsc -p tsconfig.json`，均无诊断 | `gate-typecheck-apps.log.txt`（272 B） |
| `npm run test:p0` | 0 | `1..2553` / **tests 2553** / **pass 2550** / **fail 0** / cancelled 0 / skipped 2 / todo 1 / duration 62992 ms | `gate-test-p0.log.txt`（573402 B） |
| `git diff --check` | 0 | 无输出（无空白错误） | `gate-diff-check.log.txt`（199 B） |
| `git diff --stat -- apps packages plugins tests` | 0 | **空** | 同上 |
| `git status --short -- apps packages plugins tests` | — | **空**（无未跟踪新增） | 同上 |

关于测试范围的一处偏离说明：原计划按官方门禁跑 `node tests/run-all.ts`，
并另外"合并装载 Suite 86 + 89 + 103"。经核对 `tests/run-all.ts`（13–22 行）
**只按目录枚举全部套件，不解析任何 argv 筛选参数**，无法只跑三段套件。
为避免"为筛选而改 `tests/**`"（本轮冻结），改为**跑全量 `npm run test:p0`**——
全量包含 86/89/103，证据强度高于原计划，且未触碰冻结区。本轮是纯文档轮次，
生产代码零改动，故 `fail 0` 是预期结果而非"修好了"。

两项 `skipped` 与一项 `todo` 是改动前就存在的既有跳过，不是本轮引入：

| 项 | 说明 |
|---|---|
| `skipped 2` | 既有的平台/环境条件跳过，未在本轮新增或删除 |
| `todo 1` | 既有的 `todo` 标记，未在本轮新增或删除 |

### 7.2 生产代码冻结

本轮**未修改** `apps/**`、`packages/**`、`plugins/**`、`tests/**` 的任何文件；
唯一的生产区相邻改动是 `tools/fs-identity/**` 下的新增调查脚本。

复核方式（三条都为 0 才算冻结成立）：

```bash
git diff --stat 1df480e..HEAD -- apps packages plugins tests   # 提交后应为空
git diff --stat -- apps packages plugins tests                 # 工作区应为空
git status --short -- apps packages plugins tests              # 应无未跟踪项
```

### 7.3 门禁日志指纹

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `gate-typecheck.log.txt` | 74 | `1fa4dea23cfa69c1a38e210692b96e0865f595f8e8192ba80974e2cb2e9319a3` |
| `gate-typecheck-apps.log.txt` | 272 | `c02ec54a069feafb29539bc9c6ef13782867417cbdfd4a92588ce30e2fb9a8d1` |
| `gate-test-p0.log.txt` | 573402 | `5d329707d060297e2387f80af5e501f33ab2226fc73c7dc1ee84d5e293d6a098` |
| `gate-diff-check.log.txt` | 199 | `705b0b1d1b4a654c75e603bd1cdc640a0e27ea220cd862356d3f48169fc753f6` |

> `logs/` 被 `.gitignore` 的 `logs/` 规则匹配（**任意层级**同名目录，`ripgrep` 也默认跳过），
> 暂存这些文件必须 `git add -f docs/evidence/fs-identity-design-01/logs`。
> 若漏掉 `-f`，提交里会没有日志，而工作区看起来"已 add 过"。

## 8. 提交与推送状态

| 项 | 值 |
|---|---|
| 设计分支 | `wip/fs-identity-design-01` |
| 内容提交 | `95d64dd46e9623fb0b6c77b85804d31d33108f49` |
| 内容提交父提交 | `1df480e0a17bd9d5614805beb9039a6d845784cf`（= 任务书指定基线） |
| 内容提交规模 | 30 files changed, 21091 insertions(+), 3 deletions(-) |
| 推送序列 | `95d64dd` → `51665d3`（回填 §8/§9）→ 本表校正提交；每次都用普通 `git push`，**无 force** |
| 远程分支 | `origin/wip/fs-identity-design-01` 已存在，且与本地 HEAD 一致（`rev-list --left-right --count` = `0 0`） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |
| `origin/main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（**未动**） |
| 冻结区 `1df480e..HEAD -- apps packages plugins tests` | **空** |
| 工作区 | 干净（`git status --short` 为空） |

**为什么"远程 HEAD"一栏不写具体 SHA**：这张表本身会随提交变化，任何一个写死的
远程 SHA 在下一次 push 之后立刻变成过期事实。所以只记录**可以长期成立**的断言
（"远程分支存在"且"与本地 HEAD 一致"），具体 SHA 用
`git ls-remote --heads origin wip/fs-identity-design-01` 与
`git rev-parse HEAD` 现查现比。这是本轮踩到的一次真实教训：初版写的是
`远程 HEAD = 95d64dd`，在回填提交 `51665d3` 推送之后该行即为假。

**回填说明**：本 §8/§9 是在内容提交 `95d64dd` **之后**写入的，因此回填本身产生第二个
docs-only 提交（`51665d3`），而校正上表"远程 HEAD"时点表述又产生第三个 docs-only
提交。三次提交的**内容**只在第一次确定，后两次只改本 `manifest.md`。
后两次的 SHA 不必写进本表（否则会自我引用），以 `git log --oneline` 为准。
这是 INV-01 同一套回填惯例（`1df480e` 即其回填提交），**全程未使用 `amend`**。

## 9. 最终状态

- 状态：**READY_FOR_GPT_DESIGN_REVIEW**。
- **未关闭任何风险**：`RISK-FS-IDENTITY-01` / `RISK-FS-IDENTITY-02` 仍开放。
  本轮是设计轮，交付的是契约、矩阵、兼容与迁移策略、平台能力边界与实施任务书；
  真正的关闭条件是 FIX-01…FINAL 落地并通过 H01–H06 验收。
- 未启动 `FIX-01`（需设计批准），未合并 `main`，未继续 UI-F03 后续研发。
- 必须由产品或架构负责人批准的决策：`legacy-compatibility-and-migration.md` §7 的
  **D-1…D-6**，以及 `implementation-plan.md` §3.7 的协议变更项（默认"不改变对外协议"）。
  **在 D-1…D-6 获批前，不得对旧回收记录执行"自动恢复"或"自动删除"**——
  无法证明归属的一律停在 `conflicted`，交人工判定。
