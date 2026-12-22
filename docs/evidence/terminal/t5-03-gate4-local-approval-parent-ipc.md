# T5（03 收口）门禁 4：本机审批与父 IPC 竞争（含跨 Host / parent-prompt 隔离裁决）

日期：2026-12-22
分支：`wip/terminal-t5-03-closure-20261219`
固定提交：自动化 `091adaf03cdc2491d1a0e1de615d7f205d9c309f`（父 `abc03970`）；人工验收包 `cfdc565c5d0c91f1330162b0696d6942ce26642f`（先修运行器导入 `faf884dd`，再修入口脚本路径 `50af8fdb`，再修子夹具输入输出接线 `cfdc565c`，见 §6 首败）
状态：**自动化部分 PASS（审计/裁决/父提示关闭确认修复/负对照）；物理本机审批（真实弹窗人工操作）= PASS（Windows Sandbox 交互桌面一次运行成功，8/8 `operator-observed`，见 §6.1）；生产路由未开放**

## 1. 范围与依据

排期 T5「03 收口」门禁 4：本机审批与父 IPC 竞争（含跨 Host / parent-prompt 隔离裁决）。依据：

- `docs/evidence/terminal/03c-c2-final-audit.md`：「Do not merge production terminal enablement into main until all safety gates and actual local approval verified.」
- `docs/evidence/terminal/local-arbitration-final-native-handle-pre.md`：「Not a proof of every native failure mode, cross-Host/parent prompt contention or Host-wide shutdown. Physical interactive approval ... still open」。
- `docs/evidence/terminal/03d-c2-final-local-arbitration-pre.md` §LOCAL-ARBITRATION PRE：「Before activation review explicit parent-prompt contention/close acknowledgement and whether a shared trusted launcher reservation is necessary. Never claim global OS modal arbitration...」。

本门禁拆成两块，分别给证据：

- **A. 自动化部分（本轮完成）**：固定树消费者审计、竞争/隔离裁决、父提示关闭确认缺口修复（先红后绿）、负对照（纯契约 + 真实 Windows 子进程控制）。
- **B. 物理本机审批（待测试者运行）**：真实终端执行授权弹窗的人工逐项操作验收包（Windows Sandbox），含父提示与终端弹窗并存的两个方向、跨 Host 两弹窗并存。见 §6。

## 2. 固定树审计（提交 `091adaf0`）

| 通道 | 生产实现 | 调用/接线 | 结论 |
| --- | --- | --- | --- |
| 原生模态对话框（单 Host 进程内） | `apps/server/src/native-dialog-process.ts`：模块级 `active` 私有租约，`startNativeDialog` 忙即返回 `null`；`result` 与 `closed` 分离，只在实际子进程 `close` 时释放；无决策关闭视为失败关闭 | `apps/server/src/windows-native-confirmation.ts` 的 `runNativeConfirmation`；消费者：AI V1 目录批准（`ai-catalog-approval.ts`）、AI provider 保存/探针（`ai-provider-save-approval.ts` / `ai-provider-probe-approval.ts`）、目录选择器（`folder-picker/windows-powershell.ts`）、终端本地审批（`plugins/terminal/host/terminal-local-approval.ts`） | 四类用途共用同一进程级槽位；忙时 fail-closed 不排队（R01–R07、V01–V03 覆盖双向互斥与关闭证明） |
| 父提示（AI personal-mode） | `apps/server/src/ai-terminal-approval.ts`：`approvePersonalInTerminal` 经 Node IPC 发 `ws-ai-mode-request{id,remember}`（UUID 每次请求新建），只接受 `{type:'ws-ai-mode-answer', id 相同, approved 为布尔}`；abort→false + `ws-ai-mode-dismiss`；disconnect/发送失败→`approval-unavailable`；60 s 超时→`approval-timeout` | 唯一调用点 `apps/server/src/main.ts:46`（`mode==='managed'` 且传了 `--ai-approval` 且 `process.connected`）；用途仅为 `ai-provider-management.ts` 切换 AI 审批模式（`approveMode`，`personal`/`strict` 偏好），不授予任何终端执行；父侧 broker 为 `tools/dev/ai-mode-terminal.mjs`，由 `tools/dev/v01-launcher.mjs:145` 挂接 | 与终端执行审批完全不同的进程、通道、nonce 与返回值域；终端审批流程从不读取父 IPC，父提示也不读取原生对话框结果 |
| 终端执行审批 | `plugins/terminal/host/terminal-local-approval.ts`：固定脚本 `TERMINAL_APPROVAL_SCRIPT`（标题「终端执行授权」、文案明确 OS 用户权限/项目目录非沙箱/不授予 AI 自动执行、默认焦点在「取消」），细节只含不透明项目 id、profile 与规范 cwd，16 KiB 上限，`runNativeConfirmation(..., observeClose=true)`；`terminal-approval-gate.ts` 只接受精确 `true` 且每次重查上下文与授权时效 | `git grep createTerminalLocalApproval\|createTerminalApprovalGate -- apps plugins` 仅命中插件自身与测试，**无生产路由/启动装配**（activation HOLD）。沙盒本地验收里用真实 `createTerminalApprovalGate` + `createTerminalLocalApproval` + 真实 PTY 组合运行，仍不改变仓库生产装配 | 终端执行授权只可能来自真实原生对话框子进程 stdout 精确 `APPROVED` 且观察其 close；父提示的 TRUST/DENY 无法被终端流程消费 |

## 3. 裁决

**R1（同一 Host 内的原生模态）**：维持单一进程级租约，忙时立即拒绝、不排队、不重试；只以实际子进程 close 释放租约；回调/超时/abort/`APPROVED` 文本都不能提前释放；关闭无决策=失败关闭（`approval-unavailable`/`false`）。终端 `shutdown()` 只封口并等待自身对话框真实结算，不取消无关的 AI/目录选择器对话框（R08、V02）。

**R2（parent prompt 与终端审批并发）**：**不引入共享的跨进程「受信任启动器预约」**，两者允许并存、互不阻塞也互不替代。依据：
- 父提示只决定 AI personal-mode 偏好（`ai-provider-management` 写入 approved 偏好），终端审批只决定一次会话启动；两者结果类型、请求 id、通道、显示文案都独立，无法用一方的批准去满足另一方（自动化 D01/D02/D03/H01–H03/W05 与人工验收包均有负对照）。
- 任一方关闭/取消/超时/断连只结算自身：`broker.close()` 不 abort 原生对话框（D03）；原生对话框无决策关闭不答复父提示（D02）；父提示 TRUST 不结算终端对话框（D01）。
- 共享跨进程预约只改善“两个提示不同时出现”的观感，不增加安全属性，却新增跨进程锁、死锁与启动器崩溃恢复面；不予采纳。约束：不得把父提示改名/复用为终端执行授权，不得让终端审批依赖父 IPC（代码审计已确认）。
- 仍然**不宣称**全局 OS 模态互斥；父提示与原生对话框同时出现时，用户仍应分别处理，文案已明显区分（「AI TRUST REQUEST」控制台提示 vs 独立 WinForms 窗口「终端执行授权」）。

**R3（跨 Host）**：`native-dialog-process.ts` 的 `active` 是每 Host 进程模块内状态，没有跨进程文件锁或共享 IPC；不同 Host 进程可各自同时弹出原生对话框，互不串扰。按威胁模型（ADR-021 §5 类：已能读写本机文件的同用户本地程序不在网页/远程边界防御内）明确排除“同用户任意进程弹窗/抢焦点”的全局仲裁；不新增同用户全进程锁，也**不宣称**跨 Host 串行。人工验收包用两个独立子进程同时弹窗验证各窗口结果只归属各自宿主（`cross-host-two-dialogs`）。

**R4（parent prompt 关闭确认，发现缺口并修复）**：修复前 `tools/dev/ai-mode-terminal.mjs` 的 `close()` 只拒绝当前 pending 并解绑监听；`v01-launcher.mjs` 的 stdin EOF/关闭没有通知 broker。后果：待定提示只能等 Host 60 s 超时；关闭后新请求无人应答也拖到 60 s。修复（`091adaf0`）：
- broker 改为**粘性关闭**：`close()` 幂等，拒绝当前 pending；之后每个合法 `ws-ai-mode-request` 立即得到 `{approved:false}`；不再打印新提示；畸形请求仍忽略；`line()` 恒 `false`。
- `v01-launcher.mjs`：`reader.on('close', () => { modeTerminal?.close(); })`，stdin 关闭即视为操作者无法再作答，立即失败关闭；与既有 `stop()` 里的 `modeTerminal?.close()` 幂等。

## 4. 变更清单（提交 `091adaf0`）

| 文件 | 变更 |
| --- | --- |
| `tools/dev/ai-mode-terminal.mjs` | 粘性关闭（拒绝后续合法请求、幂等、不再报告提示） |
| `tools/dev/v01-launcher.mjs` | stdin 关闭事件接线到 `modeTerminal?.close()` |
| `tests/spikes/terminal/security/launcher-approval.test.mjs` | 追加 `T5G4-A01`（粘性关闭语义）、`T5G4-A02`（启动器接线守卫）；原 3 例不动 |
| `tests/spikes/terminal/contracts/native-dialog-arbitration.test.mjs` | 追加 `T5G4-H01..H03`（Host 侧真实 Node IPC 子进程：精确应答/畸形与异 id 忽略/abort/disconnect/无 IPC/并发）、`T5G4-D01..D03`（父提示与终端原生对话框并存双向/关闭互不影响）；原 P01、R01–R10、V01–V03 不动 |
| `tests/native/terminal-local-approval-process.test.mjs` | 追加 `T5G4-W05`（真实 Windows PS5.1 合成原生确认子进程 + 真实父 IPC 子进程：TRUST 批准与 broker 关闭都不干扰活动原生子进程）；原 W01–W04 不动 |
| `tests/spikes/terminal/security/parent-ipc-child-fixture.mjs` | 新夹具：真实 `approvePersonalInTerminal` over Node IPC（approve-after-junk / abort / disconnect / no-ipc / concurrent） |
| `tests/acceptance/fixtures/t5-gate4-approval-child.mjs` | 人工验收子夹具：真实 `createTerminalApprovalGate` + `createTerminalLocalApproval` + 真实 PTY 组合，单次审批并报告 started/marker/close |
| `tests/acceptance/fixtures/t5-gate4-approval-runner.mjs` | 人工验收总控：8 个用例、操作者逐步确认、证据 JSON |
| `tests/spikes/terminal/run-t5-gate4.ps1` | 沙盒内入口：清单 SHA-256 校验 + 环境门禁 + 调起总控 |
| `tools/sandbox/Prepare-T5Gate4Sandbox.ps1` | 宿主机打包：干净 HEAD → 导出固定提交运行时子集 + 便携 Node 22.23.5 + 包内构建原生启动器 + 清单 + wsb/README/cmd |

## 5. 先红后绿、本地门禁

**先红（修复前，`091adaf0` 之前）**：

- `tests/spikes/terminal/security/launcher-approval.test.mjs`：**3 pass / 2 fail**——`T5G4-A01`（关闭后新请求未被立即拒绝）、`T5G4-A02`（启动器缺 stdin close 接线）。
- `tests/spikes/terminal/contracts/native-dialog-arbitration.test.mjs`：**18 pass / 2 fail**——`T5G4-D03` 因关闭后未拒绝新请求失败；`T5G4-D02` 属新测试里一条断言写错（期望忙时拒绝 v1，实际上一轮对话框已关闭、租约已空），修正该测试断言（`expectSpawn(f,3)` 且 v1 应成功）后不再失败，不涉及生产实现放宽。

**修复后（提交 `091adaf0`，本机 Node v22.23.4，Windows 11 x64 build 26200）**：

| 测试 | 结果 |
| --- | --- |
| `launcher-approval.test.mjs` | 5/5 |
| `native-dialog-arbitration.test.mjs` | 20/20 |
| `terminal-local-approval.test.mjs` | 9/9 |
| `tests/native/terminal-local-approval-process.test.mjs`（真实 Windows 子进程，含 W05） | 5/5 |
| 相关回归（approval-gate / authorized-operations / lifecycle / security origin-boundary） | 39/39 |
| `npm run test:p0` | 3560 tests：3557 pass / 0 fail / 2 skipped / 1 todo，exit 0 |
| `npm run typecheck`、`npm run typecheck:apps`、`npm run build:shell`、`git diff --check` | 全部通过 |

环境注意事项（保留，不伪装）：首次在 Git Bash 工具里直接跑 P0 时，继承的 `TEMP` 为 8.3 短路径 `C:\Users\ADMINI~1\AppData\Local\Temp`，`tests/suites/101` 等项目根身份套件出现 26 项 `ERR_PROJECT_UNAVAILABLE` 并在套件 99 后挂起（两次复现）；显式设置长路径 `TEMP/TMP/TMPDIR=C:\Users\Administrator\AppData\Local\Temp` 后 1 分 41 秒全量通过 3560。该现象与基线文档记载的 canonical TEMP 约束一致，与本轮改动的文件无关（改动仅在 `tools/dev` 与终端/验收测试）。

## 6. 物理本机审批人工验收包（已运行）

宿主机位置：`D:\Workspace\projects\weavespace-t5-gate4-sandbox-v4\`（约 190 MB，勿提交仓库；旧 `…-gate4-sandbox`、`…-v2`、`…-v3` 因沙盒仍开着被占用且各含一次首败，故依次重建）：

```
weavespace-t5-gate4-sandbox-v4\
  WeaveSpace-T5-Gate4.wsb        双击启动 Windows Sandbox（Networking=Disable，剪贴板禁用）
  bundle\                        映射到沙盒桌面 C:\Users\WDAGUtilityAccount\Desktop\gate4bundle
    run-gate4.cmd                沙盒内双击入口
    README.txt                   沙盒内操作说明
    evidence\                    结果写回（宿主机可见）
    tools\node-v22.23.5-win-x64\ 便携 Node v22.23.5
    repo\                        固定提交 cfdc565c 的干净运行时子集 + node_modules + 包内构建的 terminal_launcher.node
      t5-gate4-manifest.json     清单：commit、1181 个源文件 SHA-256、启动器 SHA-256（30e451b3…）、便携 Node 版本
```

**保留首败（沙盒第一次运行 `091adaf0` 首包）**：`bundle\evidence\run-20261221-164445` 与 `run-20261221-164735` 两个目录为空；控制台在 `run-t5-gate4.cmd` 清单校验通过、建好 `run-*` 后，Node 立即报 `ERR_MODULE_NOT_FOUND` 退出——`t5-gate4-approval-runner.mjs` 里 `import {attachAiModeTerminal} from '../../../../tools/dev/ai-mode-terminal.mjs'` 多写了一级 `../`（从 `repo/tests/acceptance/fixtures` 出发应为三级到 `repo`）。顶层 import 失败发生在 `try` 之前，所以既没进交互也没写出证据 JSON。修复：改为 `'../../../tools/dev/ai-mode-terminal.mjs'`（提交 `faf884dd`）。

**保留首败（沙盒第二次运行 `faf884dd` 的 v2 包，`run-20261221-165601`）**：清单通过后 Node 报 `Cannot find module 'C:\...\gate4bundle\repo\tests\spikes\acceptance\fixtures\t5-gate4-approval-runner.mjs'`——`tests/spikes/terminal/run-t5-gate4.ps1` 用 `Join-Path $here '..\acceptance\fixtures\…'` 拼接运行器路径，`$here` 是 `tests/spikes/terminal`，少了一级，实际落到了 `tests/spikes/acceptance\fixtures`。修复：改为 `'..\..\acceptance\fixtures\t5-gate4-approval-runner.mjs'`（提交 `50af8fdb`）。

**保留首败（沙盒第三次运行 `50af8fdb` 的 v3 包，`run-20261221-170006`）**：运行器与 `allow` 用例的弹窗都正常出现，点「允许本次启动」后会话确实启动（`started:true`），但随即报 `Expected values to be strictly equal: false !== true`、`markerObserved:false`、`closeStatus:null`、`phaseFinal:"running"`。原因：`t5-gate4-approval-child.mjs` 误以为 `gate.begin()` 返回带 `handle`（其实门禁按安全设计不暴露句柄），`adapter.write(reservation.handle,…)` 恒返回 false。修复：子夹具给门禁注入 `operations` 端口（`write/resize/interrupt/drainOutput` 全部来自 `adapter`），写入与读输出都改走 `gate.operate(client,{sessionId,snapshot.generation,kind:'write'|'drain'})`（提交 `cfdc565c`）。用自动批准变体在仓库与 v4 包内各实测一次生产链：`started:true, markerObserved:true, closeStatus:"released", phaseFinal:"closed"`（dialogMs≈560 ms，exit 0）。

**v4 包本地预检（cfdc565c，包内便携 Node 22.23.5）**：清单 1181 文件 0 坏、启动器 `30e451b3…` 哈希一致；包内 `run-t5-gate4.ps1` 能输出 `bundle manifest ok`、建好 `run-*`、打印标题与固定提交 `cfdc565c` 并进入 `TEST-ONLY` 与首个用例提示（管道提前 EOF 才出现 unsettled top-level await，交互控制台不会），证据 JSON 写出 `commit=cfdc565c`；子夹具 `--project='bad/project'` 输出 `reservation rejected: invalid`、`started:false`；包内自动批准变体跑通 `allow` 全链路（见上）。

八个操作者逐项确认（`operator-observed`）的用例：

1. `allow`：点「允许本次启动」→ 真实生产链路（gate → local approval → supervisor → 原生 owner → 原生 worker → node-pty CMD）启动会话、输出 `WS-GATE4-*` 标记、关闭 `released`。
2. `default-enter`：不点按钮直接按 Enter（默认焦点在「取消」）→ 拒绝、不启动。
3. `cancel-button`：点「取消」→ 拒绝、不启动。
4. `close-x`：点窗口右上角 × → 拒绝、不启动。
5. `timeout`：不操作等约 60 秒自动关闭 → 拒绝、不启动（`dialogMs ≥ 50000`）。
6. `parent-prompt-while-dialog`：父提示（控制台 `TRUST XXXXXXXX`）与终端弹窗同时存在；在控制台输入 `TRUST <码>` 只批准父提示，终端弹窗保持打开；再点弹窗「取消」→ 终端拒绝。
7. `dialog-while-parent-prompt`：先弹终端对话框，再出现父提示；点「允许本次启动」只启动终端会话并释放；之后控制台输入 `DENY` 才拒绝父提示。
8. `cross-host-two-dialogs`：两个独立子进程同时各弹一个终端对话框；`project-alpha` 点允许 → 启动并释放；`project-beta` 点取消 → 不启动；结果各归各自宿主。

测试者步骤：

1. 关闭旧沙盒窗口（映射了旧 `…-gate4-sandbox` / `…-v2` / `…-v3` 的那个），双击 `D:\Workspace\projects\weavespace-t5-gate4-sandbox-v4\WeaveSpace-T5-Gate4.wsb`。
2. 沙盒桌面打开 `gate4bundle`，双击 `run-gate4.cmd`。
3. 控制台输入 `TEST-ONLY` 回车，按屏幕提示逐项操作弹窗并按提示输入 `y` 确认；全部通过时最后显示 `T5 GATE 4 OPERATOR ACCEPTANCE PASS`。若中途失败或不确定，**不要重跑**，直接保留结果回传（保留首败）。
4. 关闭沙盒后，把宿主机 `D:\Workspace\projects\weavespace-t5-gate4-sandbox-v4\bundle\evidence\run-<UTC时间戳>\gate4-approval-evidence.json` 发回；本轮将据此回填本文件并提交证据。

验收包本地预检：清单 1181 文件哈希与启动器哈希逐一核对通过（`launcher match=True`）；`run-t5-gate4.ps1` PowerShell 解析 0 错误；CI 环境变量存在时启动即拒绝（`T5 GATE 4 ERROR: T5 gate 4 refuses CI`，exit 1）。

## 6.1 实测结果回填（2026-12-22）

回传包：`D:\Workspace\projects\weavespace-t5-gate4-sandbox-v4\bundle\evidence\run-20261221-170643.zip`，已解包归档到 `docs/evidence/terminal/t5-03-gate4-sandbox/`（`gate4-approval-evidence.json`、`parent-out-contention-a.json`、`parent-out-contention-b.json`）。

- 环境：Windows Sandbox 交互桌面，`windowsBuild=26100`，便携 `node=v22.23.5`，包固定提交 `cfdc565c`，网络禁用。
- 摘要：`status="operator-completed"`，8 个用例全部 `operator-observed`；开始 `2026-12-21T17:06:46Z`、结束 `2026-12-21T17:12:38Z`，约 6 分钟（等待含一个 60 秒超时）。
- 逐项结果：

| 用例 | 实测关键字段 | 结论 |
| --- | --- | --- |
| `allow` | `started:true, markerObserved:true, closeStatus:"released", phaseFinal:"closed", dialogMs:10489` | PASS |
| `default-enter` | `started:false, phaseFinal:"closed", dialogMs:5324`（默认焦点取消） | PASS |
| `cancel-button` | `started:false, phaseFinal:"closed", dialogMs:4463` | PASS |
| `close-x` | `started:false, phaseFinal:"closed", dialogMs:5255` | PASS |
| `timeout` | `started:false, phaseFinal:"closed", dialogMs:60092`（≥50000 约 60 秒自动关闭） | PASS |
| `parent-prompt-while-dialog` | 父提示 `parentAccepted:true, outcome:{mode:"approve-after-junk",outcome:true}`；终端 `started:false, phaseFinal:"closed", dialogMs:46620`（弹窗未被自动批准，由测试者点取消） | PASS |
| `dialog-while-parent-prompt` | 终端先 `started:true, markerObserved:true, closeStatus:"released"`；随后父提示 `parentAccepted:true, outcome:{…,outcome:false}`（DENY） | PASS |
| `cross-host-two-dialogs` | `alpha:{projectId:"project-alpha", started:true, markerObserved:true, closeStatus:"released"}`；`beta:{projectId:"project-beta", started:false, phaseFinal:"closed"}` | PASS |

回填结论：门禁 4 的物理弹窗人工验收 = **PASS**；配合前文本地自动化证据，门禁 4 完成。

## 7. 边界与 T5 剩余

- 门禁 4 自动化证据（审计、裁决、关闭确认修复与双向隔离负对照）与物理弹窗人工验收（§6.1）均已完成。
- 物理验收只覆盖 Windows 11 x64 build 26100 的 Windows Sandbox 交互桌面；单测试者、合成项目名与临时目录；弹窗由测试者肉眼确认（每步输入 `y`），非屏幕录制。
- 未合并 `main`、未发布、未启用 DSH、未开放终端生产路由/启动装配（main 保持 `04ffbe13`）。
- T5「03 收口」清单：
  1. 03 收口汇总复验与文档 — 已完成（`t5-03-closure-summary.md`）。
  （门禁 5 G-TERM 方案 A 威胁模型与负对照已 PASS，见 `t5-03-gate5-surface-a-threat-model.md`。）
- 之后是 T6（04 UI，xterm）→ T7（05）→ T8（06）→ T9（FINAL 独立审计、批准合入、本机验收）。
