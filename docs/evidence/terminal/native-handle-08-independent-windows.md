# Dock Shell · H08 独立 Windows 验收（Windows Sandbox）

验收提交：`8100020e2accae4b0dd9ccf62985bef329e6a447`（分支 `wip/terminal-h08-independent-windows`，父提交 `5cc52790`）。
环境：Windows Sandbox（一次性干净 Windows 11 x64，交互桌面，非 CI 环境），OS `10.0.26100.0` / build `26100`，Node `22.23.5`，Windows PowerShell `5.1.26100.10248` 与 PowerShell `7.6.11`。
时间：首败 `2026-12-18T17:07:27Z`；复验 `2026-12-19T02:38:22Z`–`02:39:19Z`。
范围：只改测试夹具与运行器（`tests/spikes/terminal/`）；未改生产启动器、Host、插件、`main` 或发布通道。

## 1. 首败与根因（保留不覆盖）

- 首跑提交 `5cc52790`：同一沙盒环境已满足独立条件（`independentMode=true`、`supervisorInAnyJob=false`、前两个用例 `creatorInAnyJob=false`），H07 前两个用例 PASS；H07 第三个用例（`unassigned`）在读取 `cleanup-ready.json` 时失败：
  `The process cannot access the file ... cleanup-ready.json because it is being used by another process.`
  原始摘要见 [first-failure-5cc52790-combined-summary.json](native-handle-08-independent-windows/first-failure-5cc52790-combined-summary.json)。
- 根因在测试夹具自身：夹具用 `[IO.File]::WriteAllText` 写 ready/error JSON，运行器看到 `Test-Path` 为真就立即 `ReadAllText`；Windows 上写入句柄尚未关闭时，读打开会以共享冲突（IOException）失败。该窗口偶然出现，与产品代码和沙盒环境无关，也存在于 H08 与 owner-worker 夹具的同类握手点。
- 修复提交 `8100020e`：新增 `tests/spikes/terminal/handshake-io.ps1`：
  - `Write-HandshakeText`：写同目录唯一临时文件后 `[IO.File]::Move` 原子发布，路径可见即内容完整；
  - `Read-HandshakeText`：遇可重试的 `IOException` 在超时内每 20 ms 重试。
  H07/H08/owner-worker 三组夹具与运行器的 ready/error 握手点统一改用该辅助；gate 标记文件不变。
- 判别力探针（提交前本地执行，PowerShell 5.1）：旧写入模式（写入方持有句柄时路径已可见）被探针确定性复现共享冲突（FAIL）；新辅助原子写入后读取 PASS；读取辅助在目标被另一进程短暂占用时重试成功（直接读取被阻塞，辅助返回完整 JSON）。

## 2. 独立 Windows 复验结果（提交 `8100020e`）

运行方式：在 Windows Sandbox 的交互桌面内，由宿主映射的一次性测试源（59 个文件，清单 SHA-256 校验，Git 树 `752b5b121f8acadee4c597e8b28c330f2514c188`）驱动；不联网、不加载日常项目、不写仓库。两套引擎分别以 `-IndependentWindows` 运行 H07 与 H08 拓扑。

| 套件 | 引擎 | 退出码 | 通过/总数 | 失败 | 独立模式 | 监督者不在 Job | 每个用例创建者 Job 基线 |
|---|---|---|---|---|---|---|---|
| H07 | PowerShell 5.1.26100.10248 | 0 | 3/3 | 0 | true | false | 全 false |
| H07 | PowerShell 7.6.11 | 0 | 3/3 | 0 | true | false | 全 false |
| H08-topology | PowerShell 5.1.26100.10248 | 0 | 2/2 | 0 | true | false | 全 false |
| H08-topology | PowerShell 7.6.11 | 0 | 2/2 | 0 | true | false | 全 false |

原始摘要：[combined-summary.json](native-handle-08-independent-windows/combined-summary.json)、
[H07-ps51](native-handle-08-independent-windows/H07-ps51.summary.json)、
[H07-pwsh](native-handle-08-independent-windows/H07-pwsh.summary.json)、
[H08-topology-ps51](native-handle-08-independent-windows/H08-topology-ps51.summary.json)、
[H08-topology-pwsh](native-handle-08-independent-windows/H08-topology-pwsh.summary.json)。
四次运行均 0 失败、0 跳过、0 TODO；摘要中 `targetOpenedByPid=false`、`targetTerminatedByPid=false`，原始进程 HANDLE 仅为身份/终止通道（`DuplicateHandle(original process HANDLE)`）。

**H07 三个用例要点**：A 创建前杀死创建者，目标从未创建、标记未执行、清理 Job 为空；B 创建时同时绑定外层清理 Job 与内层终端 Job，创建者退出后目标不执行，内层关闭后终止且清理 Job 为空；C 旧式“先挂起、创建者退出后再绑定”的间隙对照复现后，由监督者用原始 HANDLE 精确终止并清空。

**H08 两个用例要点**：01 创建者先不在任何 Job，加入外层后创建 Worker，仅 `JOB_LIST [inner]` 仍使 Worker 继承外层并进入内层；创建者退出后内层关闭清空 Worker。02 Host 为外层 Job 最后句柄持有者，关闭最后外层句柄同时终止创建者与 Worker，标记未执行。

同提交 GitHub CI 回归（非独立证据）：[Run 50346850064](https://github.com/xiaoyu00615/weavespace/actions/runs/50346850064)，
`h07-harness (powershell)` 与 `h07-harness (pwsh)` 两个矩阵 Job 均 success（job 155313587338 / 155313587958）。

## 3. 结论与仍开放项

- 本独立 Windows 复验只覆盖 **Windows 11 x64 build 26100（Windows Sandbox）**。H07/H08 拓扑在该环境通过；声明支持矩阵中的其他 Windows 构建、原型超时首败的最终裁决仍未完成。
- H08 仍不能整体标为 GREEN：H09（不支持平台/原生绑定缺失时拒绝启动、无 PID 回退）、H10（同一固定 SHA 原生与双平台完整回归）未完成；ConPTY 真实 shell 树证据按 03C-C 单独审计。
- H02 生产迁移、main 合并、发布、DSH 与 V0.2 保持 HOLD，本提交不触碰生产路径。
