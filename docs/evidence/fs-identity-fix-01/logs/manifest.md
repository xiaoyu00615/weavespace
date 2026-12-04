# 证据清单（FS-IDENTITY-FIX-01）

> 字节数与 SHA-256 均按文件**原始字节**计算，未做清洗或换行转换。
> 仓库 `core.autocrlf=true`，重新 checkout 后文本文件会变 CRLF，届时哈希不再匹配
> ——复核请走 `git show <ref>:<path>`。
> 所有实验只用独立目录；**未覆盖 INV-01 / DESIGN-01 的任何日志或文档**。

## 1. 环境

| 项 | 值 |
|---|---|
| 采集时间 | 2026-12-04（UTC 05:52–06:12） |
| OS | Windows 10.0.26200.9974（x64） |
| Node.js | v22.22.2（类型剥离默认开启，`.ts` 可直接 `node` 执行） |
| tsc | `node_modules/typescript/bin/tsc`（变异脚本用 node 直接调，不用 `npx.cmd`） |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp`（**必须**长路径，8.3 短路径会让项目判 UNAVAILABLE） |
| Git 基线 | `2e2695b6a0428cbc7c9eba02ea712e39eb2d5a08` |
| 设计分支 | `wip/fs-identity-fix-01` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |

复现命令（三个环境变量必须**分别赋值**，`export A=B=C` 在 bash 里只把 `B=C` 赋给 `A`）：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"
export TMP="$TEMP"

node tests/suites/139-fs-identity-exact.test.ts      # 35 用例
node tools/fs-identity/mutations-fix01.mjs --dry-run # 校验变异 find 串唯一
node tools/fs-identity/mutations-fix01.mjs           # 7 个探针 + 自动恢复
npm run typecheck && npm run typecheck:apps
npm run test:p0                                       # 2588 用例
```

## 2. 代码交付物

| 文件 | 字节 | 行 | SHA-256 |
|---|---|---|---|
| `packages/storage/exact-identity.ts` | 18042 | 397 | `b2bff58859a7e2498c5f12da385870bd04251a637402da4d29721d95f4960970` |
| `tests/suites/139-fs-identity-exact.test.ts` | 25784 | 552 | `607ccafd38094df4cab0aa4aa47d03da7d525ca972a1621f0621175274657c28` |
| `tests/types/exact-identity.typecheck.ts` | 2523 | 62 | `c0b40e03f1402a15ce87872eab805241c799f67709e937dbe394f11fe471e766` |
| `tools/fs-identity/mutations-fix01.mjs` | 11085 | 284 | `ccdf7ab35b8334e49a0ac1af747e5126945611a942c182a3e49616f70339c35e` |

`exact-identity.ts` 的哈希在三次 `test:p0` 前后各采集一次，两次记录逐字节相同
（`bytes-before-p0.txt` / `bytes-after-p0.txt`，两份 sha256 均为
`a7c99d763a0c6e373fd94734ba1295b4891c2fac34837c3b96cb62e13ff0286b`）。

## 3. 文档（4 份）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `design-review-decisions.md` | 16774 | `f7d234fd68ff23490a238053381f72d1238ab3f0c203ed61da0963b3da73bc6d` |
| `implementation-report.md` | 15566 | `f90ad5109d02b9d33f6fc70ddcc7c97f0b3a29d5f498e5f5259270b1afa5f662` |
| `test-and-mutation-report.md` | 11838 | `be9e7aceac4e0b8e50b8c8d2fb41368c01a9d0bc25847a365f65025b7ecd56c2` |
| `logs/manifest.md`（本文件） | — | 不自引用；以 `git show <ref>:docs/evidence/fs-identity-fix-01/logs/manifest.md` 为准 |

## 4. 日志（10 份）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `suites-selected.log.txt` | 1341 | `b02deee51f3006c4dee8a982e95ed3ba27ff9d67f6d37420b453bb5d119846ad` |
| `p0-run1.log.txt` | 580511 | `480c88d6612ac9adc7526fdef250940452f83b79705b8406d29e34cf8f5d19b3` |
| `p0-run2.log.txt` | 580521 | `c79e0bd06c2410966777c795e430da6de1a152d98c182bd541c5f8576d43d1b7` |
| `p0-run3.log.txt` | 580508 | `e001395b3a622a00b156560969d35f58267afca85644abcc1dc6b0330b62f97d` |
| `typecheck.log.txt` | 74 | `1fa4dea23cfa69c1a38e210692b96e0865f595f8e8192ba80974e2cb2e9319a3` |
| `typecheck-apps.log.txt` | 272 | `c02ec54a069feafb29539bc9c6ef13782867417cbdfd4a92588ce30e2fb9a8d1` |
| `build-shell.log.txt` | 892 | `d6b45ebbfde0b7fa059273d7020cc6160ae7476f9e9fe2c4d588c7e34e2a79fa` |
| `freeze-check.log.txt` | 1344 | `c74f45a78525689a2483d6de6402e4a5c4f98555933a7584d088e0cc226b16d9` |
| `bytes-before-p0.txt` | 420 | `a7c99d763a0c6e373fd94734ba1295b4891c2fac34837c3b96cb62e13ff0286b` |
| `bytes-after-p0.txt` | 420 | `a7c99d763a0c6e373fd94734ba1295b4891c2fac34837c3b96cb62e13ff0286b` |

### 4.1 变异日志（2 份，都保留）

| 文件 | 字节 | SHA-256 | 地位 |
|---|---|---|---|
| `mutations-2026-12-04T06-01-33Z.json` | 5829 | `a3d38496b449eee821073cafb1b45424fa3cffd97bcc7c4cee7db4cee152a5b6` | 早期运行：C06-03 当时用"计数含注释"的宽松写法 |
| `mutations-2026-12-04T06-10-49Z.json` | 5829 | `802ad8e55ca59c480915cc56a233eb667c0d1592acb4685c8b17a7e45223df85` | **最终证据**（收紧 C06-03 后对最终字节重跑） |

两次结论一致（行为探针 6/6 KILLED、类型探针 1/1 KILLED、恢复 SHA 均为 `b2bff588…`）。
保留早期那份是因为"收紧断言前后各跑一次"本身就是"断言收紧没有改变判别力"的证据；
**不删任何一次运行**。

### 4.2 关于 `build-shell.log.txt` 的唯一一处"清洗"

vite 的 reporter 输出第 19 行原本是 `[plugin builtin:vite-reporter] `（**行尾带一个
空格**，还带 ANSI 颜色码）。这一个空格会让 `git diff --check` 以 exit 2 报
"trailing whitespace"，于是只去掉了**那一个行尾空格**：893 B → 892 B。

除此之外**没有任何清洗**：ANSI 颜色码、警告文本、空行全部保留原样。这条记在这里
而不是悄悄改掉，是因为"证据字节被改过"必须可追溯——**改了什么、为什么改、改了之后
的哈希**三件事都要能对上。其余 9 份日志零改动（行尾空白扫描结果为 0 行）。

### 4.3 `.gitignore` 的坑（本轮再次踩到）

`logs/` 规则命中**任意层级**同名目录（`ripgrep` 也默认跳过），暂存必须：

```bash
git add -f docs/evidence/fs-identity-fix-01/logs
```

漏掉 `-f` 时 `git add` 会以 **exit 1** 退出并提示 ignored。这个 exit 1 若和
`git diff --cached --check` 串在同一个 `&&` 链里，会被误读成"空白检查失败"——
检查必须**单独成行**执行。

## 5. 门禁摘要

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0 |
| `npm run build:shell` | exit 0（既有 chunk size 警告，非本轮） |
| `npm run test:p0` ×3 | 2588 tests / 2585 pass / 0 fail / 2 skip / 1 todo，三次字节相同 |
| 19 个指定套件逐个运行 | 全部 exit 0，788 用例 0 失败 |
| `git diff --check` | exit 0 |
| 冻结文件核验 | `git diff --stat -- packages apps plugins tests` 为空 |

## 6. 生产冻结

| 检查 | 结果 |
|---|---|
| `packages/storage/local-provider.ts` | 未改 |
| `packages/storage/path-safety.ts` | 未改 |
| `packages/storage/index.ts`（生产导出链） | 未改（**故意不接入**，理由见实施报告 §7） |
| `packages/project-registry/**` | 未改 |
| `apps/server/**` / `apps/shell/**` / `plugins/**` | 未改 |
| `tests/suites/` 既有套件 | 未改（新增 139 是唯一变化） |
| 配置格式 / manifest 格式 / 项目根令牌 / DR01 | 未改 |

复核方式（提交前后各一次，命令与输出见 `freeze-check.log.txt`）：

```bash
git status --short -- packages/storage/local-provider.ts packages/storage/path-safety.ts \
    packages/storage/index.ts packages/project-registry apps plugins          # 空
git status --short -- tests/suites                                             # 空
git diff --name-status --diff-filter=MDR 2e2695b..HEAD -- packages apps plugins tests  # 空
```

## 7. Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/fs-identity-fix-01` |
| 内容提交 | `cba789daee487ec7786690271e1e29c340aff113` |
| 内容提交父提交 | `2e2695b6a0428cbc7c9eba02ea712e39eb2d5a08`（= 任务书指定基线） |
| 内容提交规模 | 20 files changed, 49764 insertions(+) |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| `origin/main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| 远程分支 | 推送后 `git ls-remote --heads origin wip/fs-identity-fix-01` = 本地 HEAD（`rev-list --left-right --count` = `0 0`） |
| 范围内变更明细 `2e2695b..HEAD -- packages apps plugins tests` | **只有 3 个新增**：`packages/storage/exact-identity.ts`、`tests/suites/139-fs-identity-exact.test.ts`、`tests/types/exact-identity.typecheck.ts` |
| `--diff-filter=MDR`（修改/删除/重命名） | **空**——既有文件零修改、零删除、零重命名 |

> `git diff --name-only 2e2695b..HEAD -- packages apps plugins tests` 会返回 **3 条**，
> 那是上面三个**新增**文件，**不是**"改动了三个既有文件"。要证明"冻结区没被动过"，
> 必须加 `--diff-filter=MDR`（或看 `--name-status` 的 `A`/`M` 前缀）。
> 只数行数会把"新增"误读成"修改"——这是本轮自查时实际踩到的判读陷阱。

> 这里**不写死**远程 HEAD 的 SHA：本表会随提交变化，任何写死的指针在下一次 push
> 之后立刻变成过期事实（DESIGN-01 轮踩过，见其 `manifest.md` §8）。
> 具体值请 `git ls-remote --heads origin wip/fs-identity-fix-01` 现查现比。

## 8. 未覆盖 / 仍开放

- **未接线生产 Provider**：`identityOfStats()` 仍然产出 number 口径的
  `String(dev):String(ino)`，精度缺陷**在运行期依然存在**。本轮只是备好了替换件。
- **未迁移历史记录**：旧 `dev:ino` 记录仍按原样被字符串比较使用。
- **未改破坏性操作资格**：回收/恢复/占位的判定逻辑一行未动。
- **风险未关闭**：`RISK-FS-IDENTITY-01` / `RISK-FS-IDENTITY-02` **仍然开放**。
- **D-1…D-6 仍待批准**：见 `docs/evidence/fs-identity-design-01/legacy-compatibility-and-migration.md` §7。
  其中 D-1（旧记录如何呈现）、D-2（是否保留旧值以便无损回滚）未批准前，不得进入 FIX-02。
