# FS-IDENTITY-FIX-02A · 证据清单

> 本轮把无损身份读取接进 Provider 的**内部核验链**；对外编码、持久化格式、历史记录
> 一律未动。目录里 4 份报告 + 12 份日志，指纹见下。

---

## 1. 环境

| 项 | 值 |
|---|---|
| 采集时间 | 2026-12-04（UTC 08:05–08:55 / 本地 16:05–16:55） |
| OS | Windows 10.0.26200.9974（x64） |
| Node.js | v22.22.2（类型剥离默认开启） |
| tsc | `node_modules/typescript/bin/tsc`（`npx.cmd` 在 Windows 上 `spawn EINVAL`） |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp`（**必须**长路径） |
| Git 基线 | `a15ffd90f857c67da272be992cf20447b66b06fa` |
| 本轮分支 | `wip/fs-identity-fix-02a` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| 基础模块 SHA | `3b8fc6075418e8fa082863cf31d0eccd1e8832d8b3a55a644b68f4ffd18ed1df`（未修改） |

复现命令（三个环境变量必须**分别赋值**）：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"
export TMP="$TEMP"

node tests/suites/140-fs-identity-provider-reader.test.ts   # 19 用例
node tools/fs-identity/mutations-fix02a.mjs --self-test     # 判定规则 6 条
node tools/fs-identity/mutations-fix02a.mjs --dry-run       # 5 个 find 串唯一
node tools/fs-identity/mutations-fix02a.mjs                 # 5 个探针 + 自动恢复
npm run typecheck && npm run typecheck:apps && npm run build:shell
npm run test:p0                                             # 2625 用例
```

---

## 2. 代码交付物（4 个）

| 文件 | 变更 | 字节（LF = git blob） | 行 | SHA-256 |
|---|---|---|---|---|
| `packages/storage/exact-identity-reader.ts` | 新增 | 10977 | 234 | `1919974f2836088465152d2b8f5160ddcfedf1a59be109842845eea201ca07db` |
| `packages/storage/local-provider.ts` | 修改 | 141224 | 3124 | `df4b3a506859ad732608473563228237fe8e29d89e90ae7f8fbe5e4041b2455a` |
| `tests/suites/140-fs-identity-provider-reader.test.ts` | 新增 | 24538 | 566 | `e1e4c64e301c443bb53e1852d355a8b4df3f28b32aa226b4902f3061b0758f0d` |
| `tools/fs-identity/mutations-fix02a.mjs` | 新增 | 14444 | 386 | `72fac15733ea9a1681500dbd0ca378cb6c9ace4f61a3dc6d0a34eaabf3651e74` |

`local-provider.ts` 对基线：**+136 / −49**（3037 → 3124 行）。

---

## 3. 文档（4 份）

| 文件 | 字节 | 行 | SHA-256 |
|---|---|---|---|
| `implementation-report.md` | 14538 | 274 | `fb80e4372841b80a9a6eee48ce17ac0d38047c42539b15229c9c9ea5db7b6597` |
| `production-identity-wiring-matrix.md` | 12712 | 189 | `f06e30638c9969fd5926eb49bb598d05cb44ff81f154495c603a88c322c08ff3` |
| `test-and-mutation-report.md` | 8639 | 173 | `9449534f53dba1e9bfb25a27944df36f346ed627603b157e26257bd77028fcae` |
| `fix-02b-cutover-plan.md` | 7009 | 127 | `a4170dc494d7e006ff8cb349fc9debd08731c788605b5e59ccd7e2d2709aada8` |

> 这四个哈希是在**文档定稿之后**采集的。若之后有人修改了其中一份，请重跑
> `sha256sum docs/evidence/fs-identity-fix-02a/*.md` 并同步本表——**不要**只改文件不改表。

---

## 4. 日志（12 份）

两列字节的含义（任务书要求区分）：

- **LF 字节** = 工作区当前字节 = **git blob 字节**。本仓 `core.autocrlf=true` 且
  `.gitattributes` 只钉 `*.md/*.ts/*.tsx/*.json/*.svg/*.dot` 为 `eol=lf`，
  **没有** `*.txt` 规则；但工作区里这些文件本来就是 LF，所以入库 blob 也是 LF。
- **检出 CRLF 字节** = 别人 clone 之后 `*.txt` 会变成的字节数（每行 +1）。
  `.json` 与 `.md` 不会变。

| 文件 | LF 字节 | 检出 CRLF 字节 | 行 | SHA-256（LF） |
|---|---|---|---|---|
| `build-shell.log.txt` | 1326 | 1356 | 30 | `77c7581d676da5f1c8797d89845f5b4e7b07958480b563b7f7e4c6633749a4fc` |
| `bytes-after-p0.txt` | 534 | 539 | 5 | `7bb2e3c1008bb4dfd03419974ef6a1aa02bf0e096a42868525a942d4f28ca726` |
| `bytes-before-p0.txt` | 534 | 539 | 5 | `7bb2e3c1008bb4dfd03419974ef6a1aa02bf0e096a42868525a942d4f28ca726` |
| `freeze-check.log.txt` | 1349 | 1378 | 29 | `ab4fbaf892bef6d0fc0d953f532e92b6c847c8afb931cff786d20eaf214892a9` |
| `mutations-2026-12-04T08-27-42Z.json` | 6069 | 6069（.json 不变） | 152 | `adb9c0f238fd3452d67c11397bef76091dcf2ed19c40419cf8b230ef1682d936` |
| `mutations-2026-12-04T08-43-30Z.json` | 6213 | 6213 | 157 | `0c1f4c943e1afbb51bd19374e140ef55b88750e269ff500ced2deec3ed8b6ede` |
| `p0-run1.log.txt` | 589713 | 605635 | 15922 | `7cff242e85db6998af745e5d89b564259e9668146a09801180e90627d47111c7` |
| `p0-run2.log.txt` | 589572 | 605494 | 15922 | `954c3cff6ee4469a0d6e22a4075b5982faceac467105d3a8bf5da311edab6ee6` |
| `p0-run3.log.txt` | 589692 | 605614 | 15922 | `503e685f822caa7b30aabe0bd13ddbe8e5733dc98d365b1991bbc706a5b9996c` |
| `suites-selected.log.txt` | 2706 | 2742 | 36 | `ad57b205c44c13dbe26d49be7c6bec1bb62b9571b3db3e22b6c64ffe4ea21dc5` |
| `typecheck-apps.log.txt` | 272 | 285 | 13 | `c02ec54a069feafb29539bc9c6ef13782867417cbdfd4a92588ce30e2fb9a8d1` |
| `typecheck.log.txt` | 74 | 79 | 5 | `1fa4dea23cfa69c1a38e210692b96e0865f595f8e8192ba80974e2cb2e9319a3` |

CRLF 列已用 `git checkout-index --prefix` 实测三点校验（`p0-run1` 605635、
`build-shell` 1356、`typecheck` 79 与推算完全一致），不是按公式想当然。

### 4.1 两份变异日志为什么都留着

| 日志 | 被测 provider SHA（前 12） | 结果 | 说明 |
|---|---|---|---|
| `…08-27-42Z.json` | `57a678ffcb2e` | 4 KILLED + 1 SURVIVED | **中间状态**：错误码映射改动之前；且当时 `expected-survivors` 计数有 bug（P05 明明存活却记 0） |
| `…08-43-30Z.json` | `df4b3a506859` | 4 KILLED + 1 SURVIVED（如预期） | **终态字节**：计数已修正为 `expected-survivors 1` |

保留第一份是因为它对应"当时的代码"，删掉会让"终态 4+1"看起来像一次就写对了。

### 4.2 `.gitignore` 的坑（第三次踩到）

`logs/` 规则命中**任意层级**同名目录（`ripgrep` 也跳过），暂存必须：

```bash
git add -f docs/evidence/fs-identity-fix-02a/logs
```

### 4.3 唯一一处行尾空白清洗

`build-shell.log.txt` 第 19 行（vite-reporter 输出）自带行尾空格，会让
`git diff --cached --check` exit 2。已用 `sed -i 's/[[:space:]]\+$//'` 去掉：
**1327 → 1326 B**，哈希按清洗后记录。没有改动任何断言或输出文本。

---

## 5. 门禁摘要

| 命令 | 结果 | 证据 |
|---|---|---|
| Suite 139 | 53 / 53 pass | `suites-selected.log.txt` |
| Suite 140（新增） | 19 / 19 pass | 同上 |
| Suite 86 / 89 / 103 | 17 / 6 / 22 pass | 同上 |
| 74,78,79,80,87,88,90,91,92,93,94,96,99 | 全 0 失败 | 同上 |
| Suite 124–138 | 全 0 失败 | 同上 |
| `npm run typecheck` | exit 0 | `typecheck.log.txt` |
| `npm run typecheck:apps` | exit 0 | `typecheck-apps.log.txt` |
| `npm run build:shell` | exit 0 | `build-shell.log.txt` |
| `npm run test:p0` ×3 | 2625 / 2622 pass / 0 fail / 2 skip / 1 todo | `p0-run*.log.txt` |
| `git diff --check` | exit 0 | `freeze-check.log.txt` |

基线 2606 → 2625（**+19** = Suite 140 用例数）；pass 2603 → 2622；fail 仍 0；skip/todo 未变。

> 单独套件按文件单跑：`tests/run-all.ts` 不解析任何 argv 筛选参数。

---

## 6. 生产冻结

本轮判定标准是**集合相等**（允许 2 新增 + 1 修改）：

```
$ git diff --name-only -- packages apps plugins tests
packages/storage/local-provider.ts
```

新增但不进 diff 的两个文件：`packages/storage/exact-identity-reader.ts`、
`tests/suites/140-fs-identity-provider-reader.test.ts`（在 `git status` 的 `??` 行）。

以下全部未改：`exact-identity.ts`（SHA 复核见日志）、`path-safety.ts`、`index.ts`、
`project-registry/**`、`apps/**`、`plugins/**`、Suite 139 及其余历史套件、协议、
配置 schema/version、持久化编码、DR01 已验收实现。

---

## 7. 未覆盖 / 仍开放

- `RISK-FS-IDENTITY-01` / `02`：**仍开放**，本轮未关闭任何一条。
- 对外 `dev:ino` 仍是舍入值（11 处，见矩阵 §6）→ 超过 `2^53-1` 的 `ino` 上仍可能误判。
- `.ws-internal` 的目录身份文本仍是有损的（D-2 要求不覆盖旧值）。
- `rename` 竞争窗口未消除；真实 ID 复用无法用 bigint 识别。
- P05（内部比较被换回文本比较）**没有**自动化判别力，见测试报告 §5.3。
- 未启动 FIX-02B，未切换持久化编码，未迁移/删除/自动升级任何历史记录，
  未修改 Host / Shell，未合并 main。

---

## 8. Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/fs-identity-fix-02a` |
| 父提交 | `a15ffd90f857c67da272be992cf20447b66b06fa` |
| 内容提交 | 见 `git log --oneline -1`（本表不写死 SHA，避免自我引用） |
| 远程分支 | 推送后 `git ls-remote --heads origin wip/fs-identity-fix-02a` 与本地 HEAD 一致 |
| `main` / `origin/main` | `79b99e53…`（未动） |
| 工作区 | 干净 |
| 未使用 | amend / rebase / merge / worktree |

核对命令：

```bash
git rev-parse HEAD
git ls-remote --heads origin wip/fs-identity-fix-02a
git rev-parse main origin/main
git rev-list --left-right --count origin/wip/fs-identity-fix-02a...HEAD   # 期望 0  0
git diff --name-status --diff-filter=MDR a15ffd9..HEAD -- packages apps plugins tests
```
