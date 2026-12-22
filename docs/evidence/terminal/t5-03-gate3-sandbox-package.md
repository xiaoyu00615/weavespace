# T5（03 收口）门禁 3：独立于 runner Job 的 Windows 实测 · Windows Sandbox 验收包

日期：2026-12-21（证据回填 2026-12-22）
分支：`wip/terminal-t5-03-closure-20261219`
包内固定提交：`d319dcd7616ae3a5e6891832e245a9f2b3233fa0`（`09c9113e` 引入验收包，`27f00b93`/`d319dcd7` 修脚本编码与 cmd 行拼接）
状态：**门禁 3 PASS（2026-12-21T16:04:12Z–16:04:34Z，测试者在 Windows Sandbox build 26100 一次运行通过，`independentMode=true`）；生产路由未开放**

## 1. 范围与依据

排期 T5「03 收口」清单第 1 项「独立于 runner Job 的 Windows 实测（生产原生启动链，非仅 H07/H08 原型；需 Windows Sandbox 人工执行）」；依据 `docs/evidence/terminal/03c-c2-final-audit.md` 与 `docs/evidence/terminal/t5-03-input-budget.md` §8。

要证明的三件事：

1. **监督者不在任何 Job 里**：测试宿主机（wrapper PowerShell）与 Node 监督者（生产终端 Host 组合）在交互桌面下运行，`IsProcessInJob(handle, NULL)`（Win32 文档语义：是否运行于**任意** Job 下）均为 `false`；CI 环境变量存在时直接拒绝。
2. **生产原生启动链真实可用且后代都在 Job 里**：用与生产/契约相同的组合 `createWindowsPtyAdapter` → `createSessionSupervisor`（`windows-pty.ts` → `windows-owner.ts` → `windows-owner-process.ts` → 原生 `terminal_launcher.node` → `windows-pty-worker.ts` → `node-pty` → `cmd.exe` / `powershell.exe`），不加载任何测试夹具或替身。外部用 `Win32_Process` 快照监督者的后代树，要求恰好 1 个 owner（命令行含 `windows-owner-process.ts`）、1 个 worker（含 `windows-pty-worker.ts`）、对应 shell（`cmd.exe` / `powershell.exe`）与 `conhost.exe`，且**每个后代** `inAnyJob=true`。
3. **无 runner Job 时的内核级清理**：硬杀（`Process.Kill()`，无任何清理代码执行）生产监督者进程，只靠 Job 关闭级联，owner / worker / shell / conhost 必须在 15 s 内全部消失、零幸存者；整轮结束仓库/终端相关残留进程为 0。

## 2. 验收包与文件

验收包在宿主机仓库外：`D:\Workspace\projects\weavespace-t5-gate3-sandbox\`（约 187 MB，勿提交仓库）：

```
weavespace-t5-gate3-sandbox\
  WeaveSpace-T5-Gate3.wsb          双击启动 Windows Sandbox（Networking=Disable，剪贴板禁用）
  .t5-gate3-bundle                 打包标记（含 commit）
  bundle\                          映射到沙盒桌面 C:\Users\WDAGUtilityAccount\Desktop\gate3bundle
    run-gate3.cmd                  沙盒内双击入口（设置便携 Node PATH/TEMP 后调用验收脚本）
    README.txt                     沙盒内操作说明
    evidence\                      运行结果写回这里（宿主机可见）
    tools\node-v22.23.5-win-x64\   便携 Node v22.23.5（与 CI 同版本，取自历史验收包）
    repo\                          固定提交 d319dcd7 的干净导出（排除 docs/diagrams/references/.github）
      t5-gate3-manifest.json       清单：commit、1176 个源文件 SHA-256、原生模块 SHA-256、node_modules 锁定信息
      tests\spikes\terminal\node_modules\   node-pty 1.1.0 等（npm ci --ignore-scripts 的隔离安装）
      plugins\terminal\native\windows\build\Release\terminal_launcher.node  在宿主机从包内同一份源码构建
```

仓库内新增/修改的文件（提交 `d319dcd7`）：

| 文件 | 作用 |
| --- | --- |
| `tests/spikes/terminal/run-t5-gate3.ps1` | 沙盒内编排与外部测量：环境/CI/Job 门禁、清单 SHA-256 校验、驱动 Node 监督者、答复观察握手、硬杀场景、残留检查、写 `summary.json` |
| `tests/spikes/terminal/t5-gate3-session.mjs` | Node 监督者：用生产组合跑 CMD 与 PS5.1 会话；等待外部观察；关闭要求 `released`、迟到输入拒绝、`shutdown()` 为 `released` |
| `tests/spikes/terminal/t5-gate3-holder.mjs` | 硬杀场景的监督者：起真实 CMD 会话并报告 ready，然后等待被硬杀（自己做 0 清理） |
| `tests/spikes/terminal/t5-gate3-job-probe.cs` | 仅测试用 C# 探针：`IsProcessInJob(handle, NULL)` 的自身/他进程 Job 归属查询，不改变任何进程状态 |
| `tools/sandbox/Prepare-T5Gate3Sandbox.ps1` | 宿主机打包脚本：要求干净 HEAD → `git archive` 固定提交 → 拷贝 node_modules/便携 Node → 在包内构建原生启动器 → 生成清单/README/cmd/wsb |

重打包（仅当需要）：
`powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File D:\Workspace\projects\weavespace\tools\sandbox\Prepare-T5Gate3Sandbox.ps1 -Force`

## 3. 测试者操作步骤（沙盒内，一次完成）

1. 确认宿主机 `D:\Workspace\projects\weavespace-t5-gate3-sandbox\` 存在，双击其中 `WeaveSpace-T5-Gate3.wsb`。
2. 等沙盒桌面出现，桌面上会有映射文件夹 `gate3bundle`（来自宿主机 `bundle`）。
3. 打开 `gate3bundle`，双击 `run-gate3.cmd`。约 1 分钟，全程自动、无需输入。
   - 预期最后显示 `T5 GATE 3 PASS`、退出码 0；窗口停在 `Press any key to close this window`。
   - 若显示 `T5 GATE 3 FAIL` 或 `T5 GATE 3 ERROR`：**不要重复运行**，直接关闭窗口，把输出目录和窗口文字（截图/抄录）一起回传，按“保留首败”处理。
4. 关闭窗口并关闭沙盒（沙盒内数据自动销毁；宿主机 `bundle\evidence\` 保留）。
5. 把宿主机目录 `D:\Workspace\projects\weavespace-t5-gate3-sandbox\bundle\evidence\run-<UTC时间戳>\` 整个打包发回（至少 `summary.json`；同目录 `observation-*.json`、`runner-result.json`、`observe-reply-*.json` 是原始证据）。本次回填见 §5。

沙盒里 `run-gate3.cmd` 等价于（仅供理解，不需要手敲）：

```
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "<bundle>\repo\tests\spikes\terminal\run-t5-gate3.ps1" -Evidence "<bundle>\evidence"
```

## 4. 验收包实际断言的清单

`run-t5-gate3.ps1` 在独立模式（不带 `-LocalDryRun`）下：

- 拒绝 `CI` / `GITHUB_ACTIONS` 环境；要求 Windows x64 且 build ≥ 26100，否则直接报错退出；
- 校验 `repo\t5-gate3-manifest.json`：1176 个源文件与 `terminal_launcher.node`（SHA-256 `1320b9c5e3e648f367e10b6f6768c5ffba46cb02cd103b510b9f7e279b84cc6f`）逐一比对，任一不一致即失败；
- `wrapperPsInAnyJob` 必须 `false`（否则 `T5 gate 3 independent supervisor already belongs to a Job`）；
- 启动 Node 监督者后立即测 `runnerInAnyJob` 必须 `false`；
- 两段会话（CMD / PS5.1）：每段在会话存活时通过 `observe-request.json` ↔ `observe-reply-*.json` 握手取外部 `Win32_Process` 后代快照：
  - 恰好 1 个 owner、1 个 worker、至少 1 个对应 shell；所有后代 `inAnyJob=true`；`reply.supervisorInAnyJob=false`；
  - 输出标记（每次运行随机 token 派生）、PS5.1 版本号、Unicode `中文` 往返、resize `101x37`、阻塞命令期间 Ctrl+C 后提示符恢复并继续输入均成功；
  - `close()` 恰好 `{status:'released'}`；关闭后写/改尺寸/中断全部返回 `false`；`shutdown()` 为 `released`；
- 硬杀场景（另起 `t5-gate3-holder.mjs` 监督者，真实 CMD 会话到位后）：
  - 杀前快照：恰好 1 owner、1 worker、≥1 shell 且全部在 Job 里；holder 自身不在 Job 里；
  - `Process.Kill()` 硬杀 holder 后 15 s 内轮询确认后代树与所有曾出现 PID 全部消失（正常为百毫秒级）；有幸存者即判失败并尽力清理；
- 监督者退出后：其遗留后代数为 0；整轮结束时命令行含 `windows-owner-process.ts` / `windows-pty-worker.ts` / `t5-gate3-holder.mjs` 的残留进程数为 0；
- 以上全部通过才写 `status='pass'` 并退出 0；`summary.json` 记录环境（OS build、PS 版本、Node 版本/路径、是否交互式会话、sessionId）、清单摘要、监督者 Job 归属、runner 原始结果、全部 cases、残留列表。

## 5. 独立 Windows Sandbox 实测结果（门禁 3 PASS）

测试者回传：`bundle\evidence\run-20261221-160418.zip`（宿主机路径，未入库）；原始证据已归档至 [t5-03-gate3-sandbox/](t5-03-gate3-sandbox/)（`summary.json`、`runner-result.json`、`observation-*.json`、`observe-reply-*.json`、`observe-request-*.json`、`kill-holder-ready.json`）。

环境：Windows Sandbox 一次性干净账户、交互桌面、网络已禁用；OS `10.0.26100.0` / build `26100` x64；Windows PowerShell `5.1.26100.10248`；包内便携 Node `v22.23.5`；node-pty `1.1.0`；`userInteractive=true`、`sessionId=1`、`ciPresent=false`。

执行方式：双击 `WeaveSpace-T5-Gate3.wsb` → 桌面 `gate3bundle\run-gate3.cmd`。**一次运行通过，无首败**（启动至结束约 22 秒：`16:04:12.210Z`–`16:04:34.268Z`）。

摘要（`summary.json`）：`status=pass`、`independentMode=true`、`localDryRun=false`、`commit=d319dcd7`、`manifest.filesChecked=1176`、`manifestSha256=32dc1ac8…`、`nativeLauncherSha256=1320b9c5…`、`error=null`、`residualTerminalProcesses=[]`。

监督者 Job 归属：`wrapperPsInAnyJob=false`；Node 监督者（pid 2304）`runnerInAnyJob=false`；观察握手服务 2 次；`runnerExitCode=0`；`runnerLeftoverPids=[]`。

| 用例 | 结果 | 关键证据 |
| --- | --- | --- |
| `cmd-production-session` | PASS（4011 ms） | 外部快照：owner node pid 2836（父 2304）→ conhost 2872 + worker node 5884（父 2836）→ conhost 1840/2324 + `cmd.exe` 3916（父 5884）；全部 `inAnyJob=true`，`supervisorInAnyJob=false`；输出标记命中；关闭 `released`、`shutdown` `released` |
| `ps51-production-session` | PASS（7104 ms） | owner node 6668 → conhost 6652 + worker node 5544 → conhost 5548/4844 + `powershell.exe` 5248；全部 `inAnyJob=true`；PS 5.1 身份、Unicode `中文` 往返、resize `101x37`、阻塞命令 Ctrl+C 后提示符恢复并继续输入均通过；关闭/`shutdown` 均 `released` |
| `host-hard-kill-job-cascade` | PASS | holder 监督者 pid 5160 `holderInAnyJob=false`；杀前 1 owner（3568）+ 1 worker（1540）+ 1 `cmd.exe`（6532）+ conhost 均在 Job；`Process.Kill()` 硬杀后 **80 ms** 后代树清空，零幸存者 |

结论：在非 CI、监督者不在任何 Job 的交互 Windows 环境中，生产原生启动链（Host → 原生 owner → 原生 worker → node-pty shell）建立的两层 Job 归属、会话功能与释放证明全部成立；硬杀监督者后仅靠 Job 级联在 80 ms 内清理整棵进程树，不依赖任何清理代码或 runner 外围 Job。

## 6. 本地干跑记录（不是独立证据，仅验证脚本机械正确）

用包内便携 Node 22.23.5 + 包内脚本、宿主机 Windows 11 x64 build 26200 以 `-LocalDryRun` 跑通整包（含清单校验）；原始摘要见 [t5-03-gate3-local-dry-run.json](t5-03-gate3-local-dry-run.json)：

| 项 | 结果 |
| --- | --- |
| 清单校验 | `bundle manifest ok: 1176 files @ d319dcd7` |
| 环境 | build 26200、PS 5.1.26100.10248、包内便携 Node v22.23.5、交互会话 |
| `cmd-production-session` | PASS（1585 ms；owner/worker/cmd/conhost 全部 inAnyJob=true） |
| `ps51-production-session` | PASS（3105 ms；owner/worker/powershell/conhost 全部 inAnyJob=true） |
| `host-hard-kill-job-cascade` | PASS（杀前 1 owner + 1 worker + 1 cmd + conhost 全在 Job；硬杀后 138 ms 树清空） |
| 退出残留 | runner leftover 0；residual terminal processes 0 |
| `independentMode` | **false**（本地干跑） |
| 监督者 Job 归属 | `wrapperPsInAnyJob=true`、`runnerInAnyJob=true`（WorkBuddy 本机工具壳本身位于 Job 内） |

因此同一份包在本地以**独立模式**（不带 `-LocalDryRun`）运行，按设计在启动前拒绝：
`T5 GATE 3 ERROR: T5 gate 3 independent supervisor already belongs to a Job`（exit 1）。这正好证明“监督者不在 Job”不是纸面假设，而是硬门禁。独立证据必须在 Windows Sandbox 交互桌面里取得，本地干跑不能代替。

## 7. 保留的首败与打包过程修复

- **首败 1（编码）**：`Prepare-T5Gate3Sandbox.ps1` 首次在 Windows PowerShell 5.1 运行即解析失败——脚本含中文字符串但为 UTF-8 无 BOM，PS 5.1 按系统 ANSI（GBK）读取导致乱码与语法错误。修复：脚本保存为 UTF-8 with BOM（`27f00b93`），逻辑未改。
- **首败 2（cmd 行拼接）**：首个成功生成的包（`27f00b93` 之前那次尝试的输出已核对）里 `run-gate3.cmd` 的 `echo Fixed commit:` 与 commit 被拆成两行——PowerShell 逗号优先级高于 `+`，`'echo Fixed commit: ' + $commit,` 被解析为两个数组元素。修复：加括号 `('echo Fixed commit: ' + $commit),`（`d319dcd7`）并 `-Force` 重打包；当前交付包为 `d319dcd7`。
- 两次均未放宽任何验收断言。

## 8. 边界与未完成项

- 门禁 3 已由 Windows Sandbox 独立实测 PASS（§5）；该证据只覆盖 Windows 11 x64 build 26100（沙盒镜像）这一环境，其他声明支持的 Windows 构建未复验。
- 沙盒内运行由测试者发起（双击 `.wsb` 与 `run-gate3.cmd`），未做屏幕录制；证据为运行器自动写出的 `summary.json` 及原始观察文件，未人工改写。
- `host-hard-kill-job-cascade` 只硬杀了监督者进程（`Process.Kill()`），不是断电/系统崩溃测试。
- 未合并 `main`、未发布、未启用 DSH、未开放终端生产路由（保持 `main` `04ffbe13` 不动）。
- T5「03 收口」清单：
  1. 03 收口汇总复验与文档 — 已完成（`t5-03-closure-summary.md`）。
  （门禁 4 已 PASS，见 `t5-03-gate4-local-approval-parent-ipc.md` §6.1；门禁 5 已 PASS，见 `t5-03-gate5-surface-a-threat-model.md`。）
- 之后是 T6（04 UI，xterm）→ T7（05）→ T8（06）→ T9（FINAL 独立审计、批准合入、本机验收）。
