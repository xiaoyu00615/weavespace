# 实验日志清单（FS-IDENTITY-INV-01）

> 字节数与 SHA-256 均为文件原始字节计算，未做清洗/换行转换。
> 所有 `runId` 独立；同一实验的多次运行分别保留，未覆盖。
> 已实测：`git cat-file -p :<path>` 取出的 blob 与工作区文件字节相同（同 SHA-256），故本表可离线复核；但仓库 `core.autocrlf=true`，重新 checkout 后文本文件变 CRLF，届时本表哈希不再匹配——复核请走 `git show`。

## 1. 环境

| 项 | 值 |
|---|---|
| 采集时间 | 2026-12-04T04:15:25.634Z |
| OS | Windows 10.0.26200.9974（x64） |
| Node.js | v22.22.2 |
| 临时卷 | C: / NTFS / 卷序列号 `0x8eface42`（dev `2398801474`） |
| 仓库卷 | D: / NTFS / dev `1754858869` |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp`（**必须**用长路径；8.3 短路径会让项目判 UNAVAILABLE） |
| 同卷 | 否 |

## 2. 实验目录

| 实验 | 脚本 | 轮次/规模 | 结论 |
|---|---|---|---|
| B01 精度 | `b01-precision.mjs` | 1 个文件 × 6 入口 | 六入口一致；该样本未越界 |
| B01b 碰撞扫描 | `b01b-collision-scan.mjs` | 20000 文件 ×2 次 | 54 越界、37 精度损失、**0 碰撞对** |
| B02 删除重建 | `b02-delete-recreate.mjs` | 2000 + 300 | 全部可区分；0 复用、0 碰撞 |
| B03 保存替换 | `b03-save-replace.mjs` | 150 | 150/150 正确判定 |
| B04 回收替换 | `b04-trash-replace.mjs` | 150 | 150/150 REJECTED |
| B05 元数据迁移 | `b05-metadata-migrate.mjs` | 30（夹具错误全 503）+ 30 + 200 | 230/230 `'moved'`，0 失败 |
| B06 连续性 | `b06-continuity.mjs` | 10 场景 | rename 保持 / 重建改变 / 原子替换转移身份 |
| B07 并发 | `b07-concurrency.mjs` | 1 / 4 / 16 并发 | 无身份重复、无重建同串 |

## 3. 原始日志

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `b01-2026-12-04T03-57-14-528Z-8babbdb0.json` | 5320 | `80c46d303b48c9c1df7d25e4641fda8b28528f5459a92cb3e7ae5227cad2a57f` |
| `b01b-2026-12-04T04-02-42-432Z-fff291b1.json` | 3111 | `111f4042c5bbb66591867d60be0160da8bb79fff951978088069582049c37e31` |
| `b01b-2026-12-04T04-13-35-884Z-7b86ed16.json` | 2837 | `85a28646795f003304a76546e13a08d9113fef493998a959574bc0e465dddc56` |
| `b02-2026-12-04T03-58-52-796Z-affdab07.json` | 3745 | `e2b2f04504dc39e4d129a083b72295dc179b827f2b33f2ff0da22c853ad811bd` |
| `b02-2026-12-04T04-00-36-148Z-e8902a17.json` | 3782 | `0b7af871b6d9e6f1d60e36da365583ab7bac22ea8b79af056fa20c9e7d9592fe` |
| `b03-2026-12-04T04-05-53-572Z-3d6e1b19.json` | 713 | `76801c83b6a8e35c829517c7cab9d9da802b9f3ce320bb6356d794504e2ce14a` |
| `b04-2026-12-04T04-05-57-859Z-43e79283.json` | 722 | `9ac2c31c752bdae44b5fc0a2b6ed03c65ad82d2240f5482da5ae38c1ead0726e` |
| `b05-2026-12-04T04-08-50-253Z-fba9638f.json` | 14963 | `c187248fc213b444edf6ff19bde6462af4daf4dcd6a5ccb9b3d7e0d60b4c1d09` |
| `b05-2026-12-04T04-09-02-792Z-dd5e857b.json` | 2533 | `8f034c4a9c4584eb6486a0f30101b3e39b00de5410a9b9cc5667fe1494e75c79` |
| `b05-2026-12-04T04-09-55-836Z-66c79f29.json` | 2534 | `2d05f927f2cdc382bdda9de71b64965d9b9f1dffa6eebd41d9941c950e29586d` |
| `b06-2026-12-04T04-12-54-840Z-2a3566d0.json` | 3054 | `8462a0c61cd186f1c348dc24c59b6d6188bb9605eeb3f9798deea1e49d73ec8a` |
| `b07-2026-12-04T04-12-55-276Z-6a5b6688.json` | 2848 | `e92d28bfebeafd7eb4c63045e303e247365f94ff9b28a69950ad61d963b67b98` |
| `env-20261204T121525.json` | 3003 | `c922686a9634b452461c97f61f7e71a9fde79399e27ad0b5ebf3cfe9b6b0a195` |
| `baseline-suites-86-89-103.log.txt` | 10739 | `5a7e2bc99cab8bf194a84172db0c1d66d98837061595f6bcf7c95a1ada2709d1` |
| `typecheck.log.txt` | 56 | `00b57427fc52da35bb9acae56e902971722a8677dd68a366736a6cdd0c90d45e` |

`b05-...fba9638f.json` 是**夹具错误**的完整保留（30/30 503，8.3 短路径）。不删除、不修正，以便复核"环境陷阱"这一结论。

`typecheck.log.txt` 在提交前做过唯一一次字节调整：原文件（57 B / `a4b79a66…`）末尾多一个空行，命中 `git diff --cached --check` 的 `new blank line at EOF`（exit 2），会让"`git diff --check` exit 0"这一门禁不成立。删除该空行后为 56 B / `00b57427…`，命令行文本本身一字未改，`npm run typecheck` 的结论（exit 0）不受影响。

## 4. 调查脚本

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `tools/fs-identity/lib.mjs` | 3270 | `461cc4e0f44b6f29d7bd5fe0d274f62ce0479769bbcee3481fcaabac0820fdb1` |
| `tools/fs-identity/env-probe.mjs` | 2511 | `c50a3221611795c579cc3bddea31a1b9e7131ff72fea50989189c6c25c168c70` |
| `tools/fs-identity/b01-precision.mjs` | 3121 | `af13340584f6c4ac337cd4b7142886813549ace4ea6557f5e12a35de7624a460` |
| `tools/fs-identity/b01b-collision-scan.mjs` | 3443 | `d4782fc714378c205772acf0f15e83f057a59edf1683b2a5307d5d220635a636` |
| `tools/fs-identity/b02-delete-recreate.mjs` | 4100 | `8e353046f23d97c4fed46c6753532adc0c1013227caf39620155a007803fe5ad` |
| `tools/fs-identity/b03-save-replace.mjs` | 4223 | `c5c10b445f93ee35be1feb72547235689f9d109451e2b2b82200d06f28e74337` |
| `tools/fs-identity/b04-trash-replace.mjs` | 3437 | `7e1d42b898ef2f25a19d3fd8ca5e976bca1ecf52f61797655e41f9ea7f5e9164` |
| `tools/fs-identity/b05-metadata-migrate.mjs` | 7015 | `a0a08207ad5c45bb14cefc935428d81d19dcfd996c3a72e8e78cea6f62b40c9f` |
| `tools/fs-identity/b06-continuity.mjs` | 6065 | `48a04d303870cc8f6d6d792b9abc6ba7a2a792c7c87154b851e4a77f53f3d78e` |
| `tools/fs-identity/b07-concurrency.mjs` | 3300 | `e6123b1502b50d538ebb1d7d11db3d6b4f9c7d90e7f7b02bd8d4e7e1c1c2cc70` |

脚本仅由 `node tools/fs-identity/*.mjs` 直接执行；`package.json`、`apps/**`、`packages/**` 均不引用。

## 5. 报告

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `investigation-report.md` | 21667 | `7420f9b210855b4b3d6b12e55e3d40556e90fa9074ec7ddf2f5d5c2d93cd05a4` |
| `identity-consumer-matrix.md` | 13798 | `bed418c11b411628483cde537fff222799e38bbf3ec7c07fa4c9ae02eb6ac54c` |
| `reproduction-report.md` | 16925 | `1d33d466b0b6ef092907da2db1159df61c83df639b786c7dcc2927609ab4fe42` |
| `repair-options.md` | 10659 | `8053df2994cdb64661bab8f405a2871175faf428fe460a756b42afaa05992722` |

`investigation-report.md` 的字节数在首次提交（`02383b4`）时为 17392，其 §12 回填最终 Git 状态后变为 19820；
两份数值都是真实测量值，前者对应"未经回填"的版本。其余三份报告自首次提交后未再改动。

**2026-12-04 追加勘误后（FS-IDENTITY-DESIGN-01）**：上表前三份哈希已更新为**追加勘误块之后的真实字节**。
三份报告各自新增了一节"勘误"，原文一字未删：

| 文件 | 追加的节 | 字节变化 |
|---|---|---|
| `investigation-report.md` | §13 勘误（C-02/03/05/09/10 + dev 语义） | 19820 → 21667 |
| `identity-consumer-matrix.md` | 附录 · 勘误（C-01 位段写反、C-11 函数名不存在、两个同名 `identityOf`） | 12496 → 13798 |
| `reproduction-report.md` | §7 勘误与修正实验（C-06/07/08/02/09 + 三条仍成立/一条被加强/一条被撤销） | 13963 → 16925 |

`repair-options.md` 未改动（其"v2:dev:ino"建议的偏差已在 `exact-identity-contract.md` §2.3 说明，
不回写原文）。

（上表为本文件生成时的字节；若报告后续编辑，以 `git show` 为准。）

## 6. 基线门禁（证明"没有影响既有行为"）

| 命令 | 结果 | 日志 |
|---|---|---|
| `node` 内联装载 Suite 86 + 89 + 103 | `tests 45 / pass 45 / fail 0 / skipped 0 / todo 0`，exit 0 | `baseline-suites-86-89-103.log.txt` |
| `npm run typecheck` | exit 0 | `typecheck.log.txt` |
| `git diff --check` | exit 0（无空白错误） | — |
| `git diff --stat -- apps packages plugins tests` | **空**（生产代码与既有测试零改动） | — |

没有跑全量 `test:p0`：本轮是只读调查，生产代码零 diff，跑全量不会改变"是否影响既有行为"这一结论；如需以全量门禁作为发布前置，应在修复实施轮执行。

## 7. 最终提交

| 项 | 值 |
|---|---|
| 分支 | `wip/fs-identity-inv-01` |
| 内容提交 | `02383b4ba2e8ec077c7b718824919e1a38cab30c`（30 files, +3857/-0） |
| 基线父提交 | `5123e6840452917abfe82e6fdc700f5ab5e0519f` |
| 推送 | `origin/wip/fs-identity-inv-01` == `02383b4` |
| `main` / `origin/main` | 均为 `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未动 |
| 工作区 | clean |

本表与本文件 §5 的 `investigation-report.md` 哈希由**第二个 docs 提交**回填；遵守"禁止 amend/rebase/merge"，
未压入 `02383b4`，回填提交自身 SHA 见 `git log --oneline -2 wip/fs-identity-inv-01`。
入库时对 `logs/**` 用了 `git add -f`（`.gitignore` 的 `logs/` 规则会忽略任意层级同名目录，`.gitignore` 本身未改）。
