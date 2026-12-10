# 验证环境（FS-IDENTITY-FIX-02A-R1-FOLLOWUP-VALIDATION）

采集时间：2026-12-04 21:19 – 21:55（GMT+8）。
本文件记录**实际执行环境**，不包含任何推断值。凡未实测的项，明确写"未测"。

## 1. 操作系统

| 项 | 实际值 | 来源 |
|---|---|---|
| 产品名 | Microsoft Windows 11 专业版 | `Get-CimInstance Win32_OperatingSystem` |
| 版本 | 10.0.26200 | 同上 |
| Build | 26200.9974（DisplayVersion 25H2，UBR 9974） | 同上 + `HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion` |
| 内核输出 | `Microsoft Windows [版本 10.0.26200.9974]`（`cmd /c ver`，中文代码页显示为乱码，数字可信） | `cmd /c ver` |

## 2. 工具链

| 项 | 实际值 |
|---|---|
| Node.js | `v22.22.2` |
| npm | `10.9.7` |
| git | `2.55.0.windows.3` |
| TypeScript（仓库内） | `7.0.2`（`node node_modules/typescript/bin/tsc --version`） |
| 依赖安装 | **未执行 `npm install`/`npm ci`**。工作区已存在由现有 lockfile 安装的 `node_modules`，`git status --short` 为空，`package-lock.json` 与 `apps/shell/package-lock.json` 均未被改动。本轮不更新依赖、不产生 lockfile 噪声。 |

## 3. 目录与文件系统

| 用途 | 路径 | 卷 | 文件系统 | 容量 / 可用 |
|---|---|---|---|---|
| 仓库工作区 | `D:\Workspace\projects\weavespace` | D: | **NTFS** | 370.4 GB / 88.9 GB 可用 |
| 测试临时目录（`os.tmpdir()`） | `C:\Users\ADMINI~1\AppData\Local\Temp`（8.3 短名；长名为 `C:\Users\Administrator\AppData\Local\Temp`） | C: | **NTFS** | 140.4 GB / **2.28 GB 可用（98.4% 已用）** |

卷身份（`fsutil fsinfo volumeinfo`，用于与 Provider 读到的 `dev` 对照）：

| 卷 | 序列号 | 文件系统 | 与 Provider `dev` 的对应 |
|---|---|---|---|
| C: | `0x8eface42` | NTFS | 实测 `dev = 2398801474 = 0x8eface42`（历史轮次已核，本轮 `dev` 值同样是 `2398801474`） |
| D: | `0x68990575` | NTFS | 未涉及身份断言，仅记录 |

**核验方式说明**：临时目录所在卷是用 `fsutil fsinfo volumeinfo C:` 与
`Get-Volume -DriveLetter C` 直接查的**临时目录所在卷**，不是"系统盘一定是 NTFS"的推断。
两者结论一致：`FileSystemType = NTFS`。

## 4. 环境异常项（必须随结论一起读）

1. **C: 仅剩 2.28 GB（98.4% 已用）**。测试临时目录就在 C:。
   本轮**未**把临时目录迁到 D:，因为历史基线（2606/2631 等）都是在 C: 上取得的，
   迁移会同时改变被测路径与卷，无法与基线比较。低余量是本轮所有结果的前提条件，
   已在下文"观察到的失败"中作为可能的环境因素列出（未证明因果）。
2. `os.tmpdir()` 返回 8.3 短名 `C:\Users\ADMINI~1\...`。历史轮次已确认：若把
   `TEMP`/`TMP`/`TMPDIR` 写成短名，`inspectProjectRoot` 会判 `REPARSE_POINT`，
   真实 Host 把项目标成 `UNAVAILABLE`。本轮所有测试运行前都显式设置三条独立赋值：

   ```bash
   export TEMP="C:/Users/Administrator/AppData/Local/Temp"
   export TMPDIR="$TEMP"
   export TMP="$TEMP"
   ```

   三个变量分别赋值（`export A=B=C` 在 bash 里只把 `B=C` 赋给 `A`）。
3. 仓库内**不存在** `.github/workflows`（`ls .github` → `No such file or directory`）。
   因此任务书提到的"两次已取消的 GitHub Actions"不可能来自该目标 SHA 的仓库树，
   本轮也不把任何 CI 结果当作证据。

## 5. Git 环境

| 项 | 实际值 |
|---|---|
| 远端 | `origin git@github.com:xiaoyu00615/weavespace.git` |
| 验证开始时所在分支 | `wip/fs-identity-fix-02a-r1-review-closure` @ `8461332ee2d3f8cdf45f0a1c8f114f9d19ca50ce` |
| 验证分支 | `wip/fs-identity-fix-02a-r1-followup-validation`（从 `6cc54c0` 新建） |
| 工作区/暂存区 | 建立验证分支前 `git status --short` 为空；无 stash |
| `main` / `origin/main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` / 同值（未动） |

## 6. 复现命令

```bash
cd /d/Workspace/projects/weavespace
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"; export TMP="$TEMP"

git fetch origin --prune
git switch -c wip/fs-identity-fix-02a-r1-followup-validation 6cc54c061f9e086325e728cd13f0c2e70a7452bb

node tests/suites/139-fs-identity-exact.test.ts
node tests/suites/140-fs-identity-provider-reader.test.ts
node tests/suites/141-fs-identity-d2-and-provider-reads.test.ts
node tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts

node tools/fs-identity/mutations-fix02a.mjs --self-test
node tools/fs-identity/mutations-fix02a.mjs --dry-run
node tools/fs-identity/mutations-fix02a.mjs

npm run typecheck && npm run typecheck:apps && npm run build:shell
npm run test:p0
```
