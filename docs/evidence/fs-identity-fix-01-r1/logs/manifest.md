# FS-IDENTITY-FIX-01-R1 · 证据清单

> 本轮只做三处运行时边界的收口 + 变异工具判别规则修正。不改 Provider 行为、
> 不迁移历史身份、不接线生产消费者、不关闭任何历史风险。

---

## 1. 环境

| 项 | 值 |
|---|---|
| 采集时间 | 2026-12-04（UTC 07:05–07:35 / 本地 15:05–15:35） |
| OS | Windows 10.0.26200.9974（x64） |
| Node.js | v22.22.2（类型剥离默认开启，`.ts` 可直接 `node` 执行） |
| tsc | `node_modules/typescript/bin/tsc`（变异脚本用 node 直接调，`npx.cmd` 在 Windows 上 `spawn EINVAL`） |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp`（**必须**长路径；8.3 短路径会让项目判 UNAVAILABLE） |
| Git 基线 | `a0deb059f7b89c9141d4666a82fd0b39e64433d5`（来源分支 `wip/fs-identity-fix-01`） |
| 本轮分支 | `wip/fs-identity-fix-01-r1` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |

复现命令（三个环境变量必须**分别赋值**，`export A=B=C` 在 bash 里只把 `B=C` 赋给 `A`）：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"
export TMP="$TEMP"

node tests/suites/139-fs-identity-exact.test.ts        # 53 用例
node tools/fs-identity/mutations-fix01.mjs --dry-run   # 校验 10 个 find 串唯一
node tools/fs-identity/mutations-fix01.mjs --self-test # 只验证判定规则（8 条）
node tools/fs-identity/mutations-fix01.mjs             # 10 个探针 + 自动恢复
npm run typecheck && npm run typecheck:apps && npm run build:shell
npm run test:p0                                         # 2606 用例
```

复现权威红测（**会临时改写模块**，脚本内含恢复）：

```bash
cp packages/storage/exact-identity.ts /tmp/ei.ts
git show a0deb05:packages/storage/exact-identity.ts > packages/storage/exact-identity.ts
node tests/suites/139-fs-identity-exact.test.ts   # 期望 11 条失败
cp /tmp/ei.ts packages/storage/exact-identity.ts  # 必须恢复
sha256sum packages/storage/exact-identity.ts      # 应回到 3b8fc607…
```

---

## 2. 代码交付物（4 个，全部在获准清单内）

| 文件 | 变更 | 字节 | 行 | SHA-256 |
|---|---|---|---|---|
| `packages/storage/exact-identity.ts` | 修改 | 22452 | 473 | `3b8fc6075418e8fa082863cf31d0eccd1e8832d8b3a55a644b68f4ffd18ed1df` |
| `tests/suites/139-fs-identity-exact.test.ts` | 修改 | 42601 | 888 | `c102d7a56a11b586b0f443184f23626db8e2eff5a6dc27a891c9c983328280f4` |
| `tests/types/exact-identity.typecheck.ts` | 修改 | 3227 | 74 | `1daf175a2d23f3b95392a76433d503fc0c57dd8d8660aa731acf47e9102296f4` |
| `tools/fs-identity/mutations-fix01.mjs` | 修改 | 20414 | 503 | `9abbe18bb8074cad98dc1e05003dab3bdeb463b0b17d4990c612b6a2cc3223c7` |

对基线的 diff：`745 insertions(+), 102 deletions(-)`，分布
`exact-identity.ts +93/−17`、`139-*.test.ts +338/−2`、`typecheck.ts +12`、
`mutations-fix01.mjs +302/−85`。

用例数：35 → **53**（+18，等于 p0 的 2588 → 2606）。
`@ts-expect-error` 指令：9 → **11**。

---

## 3. 文档（2 份）

| 文件 | 字节 | 行 | SHA-256 |
|---|---|---|---|
| `implementation-report.md` | 10923 | 219 | `4a3341099bcfce9f45e44e4d61210ae2406027dd6761d9e53586bcb0faccc1d7` |
| `test-and-mutation-report.md` | 14490 | 265 | `66b8a1d8fcc18068ef89aa4b701cbe7c563e3a2e860a77749f8a0d3df517b360` |

> 本轮任务书没有 A 节（无设计勘误要求），因此**不产生** `design-review-decisions.md`；
> 规范补充仍以 FIX-01 的那份为准。这里只放实施报告与测试/变异报告。

---

## 4. 日志（16 份）

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `red-suite139-baseline-module.log.txt` | 21491 | `dc16031f7ed70472c65caf2415e3001667f746edada57d432874cad3548b360c` |
| `red-suite139-before.log.txt` | 21189 | `bbf935e4a3e5992e8112eef6512cfefeb21fa2719eccc4b543af1a2a5bfabb0d` |
| `mutation-judging-selftest.log.txt` | 971 | `6257df6ea11b3e14c6daba99efbdb714ea8e1fa6df785b5653f1b2555275e140` |
| `mutations-2026-12-04T07-21-22Z.json` | 11916 | `d1da78336cdb77326335eca4d9f32965df0598b03d8a5d9ecf953a27d8b78c3e` |
| `mutations-2026-12-04T07-22-25Z.json` | 12024 | `efdd78ecbc82a530da949742886c0836b9e2e29f465a006ab62f7ced931e2e59` |
| `mutations-2026-12-04T07-29-32Z.json` | 12024 | `f3df89e4a9efa086c271eb555d3bf84029d2028e3d5697fb3cc9e587d45ef1da` |
| `suites-selected.log.txt` | 455 | `13786f00663afd9be9600855427e49e52c5959ead81c0ffe25d8e2b7310f3bcb` |
| `typecheck.log.txt` | 74 | `1fa4dea23cfa69c1a38e210692b96e0865f595f8e8192ba80974e2cb2e9319a3` |
| `typecheck-apps.log.txt` | 272 | `c02ec54a069feafb29539bc9c6ef13782867417cbdfd4a92588ce30e2fb9a8d1` |
| `build-shell.log.txt` | 892 | `40c9e568e534f53f84950285a877c29b9d36a634b6c97b305ee37b6eb5301515` |
| `bytes-before-p0.txt` | 420 | `7c4fb962f379486349cef8e4576d7b862b22348013cee37c15f067bca5530a6e` |
| `bytes-after-p0.txt` | 420 | `7c4fb962f379486349cef8e4576d7b862b22348013cee37c15f067bca5530a6e` |
| `p0-run1.log.txt` | 584658 | `7036fca344105add74ad255944b9e99451c80c3aa4b5b571fc093870294780bb` |
| `p0-run2.log.txt` | 584694 | `82657043e5a083dced3d49d89e5075fd82f2963570844869243e0cde0afd40b7` |
| `p0-run3.log.txt` | 584761 | `dfee66bb5328b215c0f77c7e17142048f805ae9d6046d0c5a0e80c9d58d8deb0` |
| `freeze-check.log.txt` | 1470 | `8f5ac35fba9986b9ceba637e0653186960df9961cfa4710b41179ee84dc89e25` |

### 4.1 三份变异日志为什么都留着

它们不是三次"重跑同一个东西"，而是三个**不同状态**：

| 日志 | 模块 SHA（前 12） | 模块字节 | KILLED | 状态 |
|---|---|---|---|---|
| `…07-21-22Z` | `3d1996eae710` | 21637 | 9/10 | M10 **SURVIVED**——C09-04 初版是假判别力 |
| `…07-22-25Z` | `3d1996eae710` | 21637 | 10/10 | 修好 C09-04 后同一模块重跑 |
| `…07-29-32Z` | `3b8fc6075418` | 22452 | 10/10 | 最终字节（头部补了 R1 边界说明） |

只留最后一份会让读者以为这套探针一次写对了。第一份才是本轮最值得看的东西：
它证明"我原本以为咬住了，其实没有"。详见 `test-and-mutation-report.md` §6.3。

### 4.2 `bytes-before-p0.txt` 与 `bytes-after-p0.txt` 同哈希

这是**预期的**：两份文件记录的是三次 `test:p0` 前后被测文件的指纹，本来就该一致。
`cmp` 通过即"三次运行期间源码字节未变"。它不是"忘了采集"。

### 4.3 `.gitignore` 的坑

`logs/` 规则命中**任意层级**同名目录（`ripgrep` 也默认跳过），暂存必须：

```bash
git add -f docs/evidence/fs-identity-fix-01-r1/logs
```

只写 `git add docs/evidence/fs-identity-fix-01-r1` 会**静默漏掉整个 logs 目录**，
而工作区看起来"已经 add 过"。

### 4.4 两处行尾空白清洗

`build-shell.log.txt`、`red-suite139-*.log.txt` 里有 `git diff --check` 会报的行尾空白
（构建器输出与 TAP 里的 `# 期望：…` 标题行自带）。已用 `sed -i 's/[[:space:]]\+$//'`
去掉，字节数与哈希按清洗后记录。**没有**改动任何断言或输出文本，只删行尾空格。

### 4.5 本表的哈希是**提交工作区字节**（LF），重新检出 `.txt` 会变

本仓 `core.autocrlf=true` 且 `.gitattributes` 只把 `*.md` / `*.ts` / `*.tsx` / `*.json` /
`*.svg` / `*.dot` 钉成 `eol=lf`，**没有** `*.txt` 规则。因此：

| 文件类型 | blob（= 提交时工作区） | 重新检出后 |
|---|---|---|
| `.md` / `.json` / `.ts` | LF | LF，字节与哈希**不变** |
| `.log.txt` / `.txt` | LF | **CRLF**，每行 +1 字节，字节与哈希**会变** |

实测（`git checkout-index --prefix=/tmp/co/` 模拟全新检出）：

```
build-shell.log.txt   工作区 892 B  →  检出 916 B（24 行全部 CRLF）
manifest.md           工作区 10905 B →  检出 10905 B（不变）
mutations-…07-29-32Z.json 12024 B →  12024 B（不变）
exact-identity.ts     22452 B →  22452 B（不变）
```

所以拿本表核对时，请先让 `.txt` 保持 LF（`git config core.autocrlf false` 后重新检出，
或 `dos2unix docs/evidence/fs-identity-fix-01-r1/logs/*.txt`），否则**只有 `.txt` 行会报不一致**。
这不是日志被改过，是换行转换。代码与 `.md` / `.json` 的哈希在任何平台都稳定。

---

## 5. 门禁摘要

| 命令 | 结果 | 证据 |
|---|---|---|
| Suite 139 | 53 tests / 53 pass / 0 fail，exit 0 | §4 + 本节命令 |
| Suite 86 / 89 / 103 | 17 / 6 / 22 pass，全 exit 0 | `suites-selected.log.txt` |
| `npm run typecheck` | exit 0 | `typecheck.log.txt` |
| `npm run typecheck:apps` | exit 0 | `typecheck-apps.log.txt` |
| `npm run build:shell` | exit 0 | `build-shell.log.txt` |
| `npm run test:p0` ×3 | 2606 / 2603 pass / 0 fail / 2 skip / 1 todo；耗时 63438 / 64374 / 67081 ms | `p0-run*.log.txt` |
| `git diff --check` | exit 0 | `freeze-check.log.txt` |
| 冻结区集合比对 | 与获准清单完全一致 | `freeze-check.log.txt` |

基线对照：`2588 → 2606`（+18）；`2585 → 2603` pass（+18）；fail 仍 0，skip/todo 不变。

> 单独套件按文件单跑：`tests/run-all.ts` **不解析任何 argv 筛选参数**
> （DESIGN-01 轮已确认），不存在 `--suites` 这类能力。

---

## 6. 生产冻结

本轮的判定标准与 FIX-01 不同：**允许修改 3 个文件**（模块、套件、类型测试），
外加变异脚本。所以不能再用"diff 为空"当标准，改成**集合相等**：

```
$ git diff --name-only -- packages apps plugins tests
packages/storage/exact-identity.ts
tests/suites/139-fs-identity-exact.test.ts
tests/types/exact-identity.typecheck.ts
```

与获准清单求差集：空。`--diff-filter=MD` 对基线：正好这 3 个 `M`，无 `D`、无其他 `M`。

以下全部**未改**：

| 项 | 状态 |
|---|---|
| `packages/storage/local-provider.ts` | 未改 |
| `packages/storage/path-safety.ts` | 未改 |
| `packages/storage/index.ts` | 未改（**未把新函数接入生产导出链**） |
| `packages/project-registry/**` | 未改 |
| `apps/server/**`、`apps/shell/**` | 未改 |
| `plugins/**` | 未改 |
| 其他历史测试（86/89/103/124–138 等） | 未改 |
| 协议、配置格式、manifest 格式、项目根令牌 | 未改 |
| DR01 已验收实现 | 未改 |

---

## 7. Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/fs-identity-fix-01-r1` |
| 内容提交 | 见 `git log --oneline -2`（本表不写死 SHA，避免自我引用/过期） |
| 父提交 | `a0deb059f7b89c9141d4666a82fd0b39e64433d5`（= 任务书指定基线） |
| 远程分支 | 推送后 `git ls-remote --heads origin wip/fs-identity-fix-01-r1` 与本地 HEAD 一致 |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| `origin/main` | 同上（未动） |
| 工作区 | 干净 |

复现核对：

```bash
git rev-parse HEAD
git ls-remote --heads origin wip/fs-identity-fix-01-r1
git rev-parse main origin/main
git rev-list --left-right --count origin/wip/fs-identity-fix-01-r1...HEAD   # 期望 0  0
git diff --name-status --diff-filter=MD a0deb05 -- packages apps plugins tests  # 期望 3 个 M
```

> 不写死远程 HEAD 的 SHA：本表会随提交变化，任何写死的指针在下一次 push 之后就过期
> （DESIGN-01 轮踩过）。因此本表**没有**"回填 SHA"的第二次提交；后续若补记说明（本轮
> 就补了 §4.5 的换行符陷阱），一律作为**新增 docs-only 提交**，不使用 `amend`。

---

## 8. 未覆盖 / 仍开放

- `RISK-FS-IDENTITY-01` / `RISK-FS-IDENTITY-02`：**仍开放**。
- 生产消费者**零接线**：`identityOfStats()` 仍是 number 口径，运行期精度缺陷照旧存在。
- `FreshIdentity` / `OperationEligibility` / 任何授权 API：未实现（`C06-02` 继续拦截 8 个禁用导出名）。
- 历史记录迁移、回收区行为、manifest 格式：未动。
- D-1～D-6 六条兼容决策：仍待产品或架构负责人批准；D-1 / D-2 未批准前不得进入 FIX-02。
- 本模块不解决"精确 ID 被真实复用"——`match` 只表示同一标识，不表示对象连续。
- 未启动 FIX-02，未合并 main，未继续 UI-F03。
