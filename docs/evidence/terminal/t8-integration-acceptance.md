# T8 完整 Host / 真实 Chrome / Windows 端到端集成验收结果与证据

日期：2026-12-24
分支：`wip/terminal-t8-integration-20261224`（从 `main` `78c5d36b` 切出）
计划文档：`docs/evidence/terminal/t8-integration-acceptance-plan.md`
状态：**T8 测试、辅助、工作流与本地验收已完成；生产代码未改动；工作区结果待固定提交复验与远端 CI。** 未修改 `main`、未发布、未打 tag、未改版本号；DSH 关闭；终端生产默认仍关闭。

> 按用户要求，T8 计划、变更说明、新增测试与证据先保留在工作区，在本地验收通过后一起提交；固定提交复验与 CI 结论见 §6（当前尚未产生，不冒充通过）。

## 1. 交付内容

T8 为集成验收切片，不新增终端功能、端点、错误码、设置字段、依赖或权限模型；**生产代码零改动**。新增/改动如下：

1. **真实 Host / Shell / 终端页集成验收测试与辅助**：
   - `tests/spikes/terminal/ui/t8-integration-helpers.mjs`：临时受管工作区与 `workspace.json`、真实 Host + 真实终端扩展装配、回环 Vite 开发/预览服务、真实 Chrome CDP 驱动、执行上下文切换、Shell/终端 DOM 操作、请求与泄露记录；
   - `tests/spikes/terminal/ui/t8-real-shell-e2e-browser.mjs`：`H04`/`H01`/`H02`/`H03`/`H05` 真实 Shell 产品链路；
   - `tests/spikes/terminal/ui/t8-built-preview-browser.mjs`：`H06` 生产构建产物 `dist` + `vite preview` 路径；
   - `tests/native/t8-terminal-fault-matrix.test.mjs`：`T8-F01`～`T8-F07` 真实 Host / 真实 Windows shell 极限与故障矩阵；
   - `tests/spikes/terminal/ui/t8-integration-static.test.mjs`：`T8-S01`～`T8-S04` 默认关闭、DSH 关闭、原生审批文案、安全扫描范围、工作流步骤与文档锚点。
2. **CI 工作流**：`.github/workflows/terminal-04-ui.yml`
   - `on.push.branches` 增加 `wip/terminal-t8-integration-20261224`（保留原分支）；
   - 在既有 T7-4 步骤之后追加 4 步：`T8 integration static and security regression tests`、`T8 real Chrome real-Shell product E2E test`、`T8 real Chrome built preview terminal test`、`T8 real Windows fault and limit matrix test`；未改动既有 T6/T7 步骤。
3. **文档**：本文件、`t8-integration-acceptance-plan.md`、`t8-integration-acceptance-verification/`，并一并提交此前未跟踪的 `docs/evidence/terminal/t5-t7-change-summary.md`。

## 2. 与计划的对照、首败与测试修正

- `t8-integration-acceptance-plan.md` §3 冻结的测试矩阵、证据目录与 CI 步骤均按计划落地；**未发现需要修改生产代码的真实产品缺陷**。
- 全部首败均保留在验证目录，均为测试自身假设/清理问题，修正仅限测试与测试辅助：
  1. **静态首跑**（`first-run-static.tap`，4 项 = 1 通过 / 3 失败）：`T8-S01` 读错插件清单字段（`activate` 实际不在 manifest 顶层）；`T8-S02` 引用了安全扫描文件中不存在的字面规则名；`T8-S03` 等待工作流加入 T8 触发/步骤。前两项修正测试读取方式，第三项在补工作流后转绿。
  2. **真实 Shell 首跑**（`first-run-real-shell-summary.json` / `-stdout.txt`）：全新 Chrome profile 的真实 Shell 默认进入 Demo，测试误以为会直接进入 live；改为写入正常已验证的工作区恢复记录后重载进入 live。另修正：首个被测项目的树根默认折叠，需点击展开；Dock 需点击终端标签；xterm 屏幕子树合法显示 PowerShell 提示符中的项目路径，泄漏审计改为仅 UI 外壳不得出现路径；iframe 卸载导致的 `ERR_ABORTED` 属于预期网络事件。
  3. **构建预览首跑**（`first-run-built-preview-stdout.txt`）：测试在创建会话前就等待 xterm 挂载而超时；改为先等待空态、创建会话后再等待 xterm。
  4. **故障矩阵首跑**（`first-run-fault-matrix.tap`，7 项 = 4 通过 / 3 失败）：`F02`/`F05` 中流读取中止产生未捕获拒绝（测试未 `catch`）；`F07` 清理临时目录时 `rm` 参数错误；均为测试代码修正，生产行为未改。
- **等价记录**：真实 Host 进程故障矩阵在未改生产代码的基线 `78c5d36b` 上复跑为 **7/7 通过**；真实 Chrome 产品链路与预览路径在首次测试修正后于工作区 **全部通过**。

## 3. 本地验收结果（工作区，基线 `78c5d36b` + T8 测试/工作流/文档未提交）

| 项目 | 结果 | 证据文件 |
| --- | --- | --- |
| T8 静态测试 + T6-5 安全扫描 | **10/10 通过**（`T8-S01..S04` + `T65-SCAN-01..06`） | `t8-static-and-scan-rerun.tap` |
| 真实 Chrome 真实 Shell 产品链路 `H04/H01/H02/H03/H05` | **5/5 通过**（Chrome 159.0.8154.60） | `t8-real-shell-e2e-browser-summary.json`、`t8-real-shell-e2e-browser-stdout.txt` |
| 真实 Chrome 构建产物预览 `H06` | **1/1 通过**（`dist` + `vite preview`） | `t8-built-preview-browser-summary.json`、`t8-built-preview-browser-stdout.txt` |
| 真实 Windows 极限/故障矩阵 `T8-F01..F07` | **7/7 通过** | `t8-fault-matrix.tap` |
| 真实 Chrome 回归 T6-1/T6-5/T6-3/T6-4/T7-1/T7-2/T7-3/T7-4 | T6-1 4/4、T6-5 5/5、T6-3 11/11、T6-4 8/8、T7-1 5/5、T7-2 4/4、T7-3 6/6、T7-4 1/1 | 各 `*-summary.json`、`*-stdout.txt` |
| 终端纯/静态测试 + `156-ui-f04-02-bottom-panel` | 354 项 = **353 通过 / 1 失败**；唯一失败为已知本机 Node 版本断言（本机 `v22.23.4`，断言/CI `v22.23.5`） | `terminal-pure-regression.tap` |
| 真实进程测试 `T62-P01`/`T72-P01` | 2/2 通过（单独运行） | `terminal-process-alone.tap` |
| 真实进程冲突 `T74-CONFLICT-01` | 1/1 通过（单独运行） | `t7-05-conflict-alone.tap` |
| 架构测试 | 6/6 通过 | `architecture.tap` |
| 开发配置/启动器 | 9/9 通过 | `dev-config-launcher.tap` |
| `npm run test:dev-ai` | 9/9 通过 | `dev-ai.tap` |
| `npm run check:package` | PASS（静态包结构检查） | `check-package.txt` |
| 165 Shell 生命周期真实 Chrome | 用例 **16/16 PASS**；包装脚本退出码 1 仅因脚本末尾 `git diff --exit-code HEAD` 检查到未提交的 T8 改动（见 §6 待干净固定提交重跑） | `lifecycle-165-stdout.txt` |
| 全量 P0 | **3561 项 = 3558 通过 / 0 失败 / 2 跳过 / 1 待办**（长路径 `TEMP/TMP/TMPDIR`） | `p0-excerpts.txt` |
| typecheck（root / apps / terminal）、`build:shell`、`build:terminal`、原生启动器构建、`git diff --check` | 全部 exit 0 | `gates.txt` |

### 3.1 真实 Shell 产品链路摘要（`t8-real-shell-e2e-browser-summary.json`）

- **H04 默认关闭**：真实 Shell 启动后终端标签 `active=false`，未产生任何终端请求。
- **H01 启用与真实会话**：经真实插件目录启用 `weavespace.terminal`，打开底部终端，iframe 为 `terminalOrigin + '/#project=project-a'`；新建真实 PowerShell 5.1 与 CMD 会话，各自输出含中文的标记并回显；`approvalCalls=2`、运行计数 2、终端页存储 `[0,0]`。
- **H02 设置保存与重载**：经真实设置面板保存 `{defaultProfileId:'windows-powershell-5.1', followActiveProject:true, fontSize:16, cursorBlink:true}`，`terminal-preferences-v1.json` 为 117 字节（含 version）；页面重载后 xterm 呈现字号 16/闪烁 true，两条会话标签仍在。
- **H03 停用守卫**：会话运行时尝试在插件面板停用终端，得到既有固定提示「终端仍有会话或等待审批，请先在终端面板结束全部会话」，偏好保持启用；结束两条会话并关闭清理后 guard 四项归零，再次停用成功并显示「已停用 weavespace.terminal」，偏好变为停用、iframe 卸载。
- **H05 泄露与网络审计**：全程请求仅发往 Shell / 终端两个回环 origin（共 1848 条请求，终端 origin 132 条）；终端页无 Web 存储；Shell/终端 DOM 与日志不含 Host 令牌或项目根路径；无未处理异常。
- 限制：自动化审批使用受信测试注入端口（`runConfirmation`），不点击原生 Windows 审批对话框（由 T5 门禁 4 与 T9 本机验收覆盖）；使用临时受管工作区与临时项目根。

### 3.2 构建产物预览摘要（`t8-built-preview-browser-summary.json`）

- 使用生产 `build:shell` 与 `build:terminal` 的 `apps/*/dist`，`vite preview` 提供真实 Shell 与终端页：
  - Shell 响应头 `X-Frame-Options: DENY`，CSP `frame-ancestors 'none'; frame-src http://127.0.0.1:<terminalPort>`；
  - 终端页无 `X-Frame-Options`，CSP 为既有冻结值（仅 `style-src 'self' 'unsafe-inline'` 放宽）；
  - 真实构建版 Shell 通过插件目录启用终端、打开面板、加载构建版 xterm 资源并创建真实 CMD 会话输出标记 `T8-BUILT-PREVIEW-*`；共 34 条请求，无外部资源请求，终端页存储 `[0,0]`。

### 3.3 极限与故障矩阵摘要（`t8-fault-matrix.tap`）

- `T8-F01`：真实 Host 顺序创建 8 个会话成功，第 9 个返回 409 `ERR_TERMINAL_CAPACITY`；关闭 1 个后可再创建，全部关闭后 guard 归零、清理均为 `released`。
- `T8-F02`：真实 PowerShell 5.1 大输出期间背压生效，会话不崩溃、单帧不超限、缓冲有界并披露缺口；超长输入 4096 B 以上与非法 resize 返回 400 `ERR_TERMINAL_INVALID`。
- `T8-F03`：2 个运行中 + 1 个待审批会话时 `host.close()` 取消审批、停止归属 shell、释放存储锁，同 `storeDir` 可重新启动；标记文件在 close 后不再更新。
- `T8-F04`：撤销项目权限后仅该项目会话被关闭，后续写入被拒；另一项目独立会话可继续交互，新创建/项目列表对撤销项目拒绝。
- `T8-F05`：shell 异常退出仅使对应会话进入失败/关闭且不自动复活，另一 CMD 会话可继续交互并正常关闭。
- `T8-F06`：审批拒绝与等待中取消均以 `closed` 结束，真实 shell 未启动，guard 归零，之后新会话正常。
- `T8-F07`：损坏/超限设置文件回退默认值；并发保存串行完成且最终为完整合法 5 字段 JSON；保存失败返回 503 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`、固定文案、旧文件保留、响应不泄露路径/令牌/异常细节、无日志。

## 4. 测试/断言变更清单

| 类型 | 文件 | 说明 |
| --- | --- | --- |
| 测试辅助 | `tests/spikes/terminal/ui/t8-integration-helpers.mjs` | Vite、真实 Host、Chrome/CDP、工作区夹具与审计 |
| 真实 Chrome E2E | `tests/spikes/terminal/ui/t8-real-shell-e2e-browser.mjs` | `H04/H01/H02/H03/H05` |
| 真实 Chrome 预览 | `tests/spikes/terminal/ui/t8-built-preview-browser.mjs` | `H06` |
| 真实进程矩阵 | `tests/native/t8-terminal-fault-matrix.test.mjs` | `T8-F01..F07` |
| 静态/安全回归 | `tests/spikes/terminal/ui/t8-integration-static.test.mjs` | `T8-S01..S04` |
| CI | `.github/workflows/terminal-04-ui.yml` | 增加 T8 分支触发与 4 个 T8 步骤（既有步骤未改） |
| 生产代码 | 无 | 未修改任何生产代码 |

## 5. 限制与如实边界

- 两个浏览器用例均使用受信测试注入的审批端口（`runConfirmation`），不宣称点击原生人工审批弹窗；原生弹窗仍以 T5 门禁 4 证据与 T9 本机验收为准。
- 所有测试使用临时受管工作区与临时项目根，不触碰用户真实目录/配置。
- 真实 Shell E2E 通过 Vite 开发服务器运行；生产构建路径由 `H06` 单独验证。
- 终端纯回归 1 项失败仅为本机 Node `v22.23.4` 与既有断言 `v22.23.5` 不一致，属已知本机差异，不改断言；CI 使用 `22.23.5`。
- 本轮出现一次测试并发抖动：`t7-05-terminal-external-conflict.test.mjs` 与 `terminal-host-extension-process.test.mjs` 放在同一个 `node --test` 调用并发运行时，`T74-CONFLICT-01` 因清理阶段 fetch 中止产生未处理拒绝而失败；单独运行通过（`t7-05-conflict-alone.tap`、`terminal-process-alone.tap`），且 CI 工作流本来分别以独立步骤运行这两个文件。首次失败保留在 `terminal-native-process-first-failure.tap`。
- 未合并 `main`、未发布、未打 tag、未改版本号；DSH 关闭；终端默认仍关闭；不改写 T5–T7 既有证据结论。

## 6. 固定提交复验与 CI

- 工作区结果已提交到分支 `wip/terminal-t8-integration-20261224`：`cf39bda1`（`test(terminal): add T8 integration acceptance suite, evidence and CI steps`）。
- **干净固定提交 `cf39bda1` 上的 165 重跑**：`script_exit=0`，16 个用例全部 `PASS`，JSON `exit:0`；证据为 `lifecycle-165-clean-stdout.txt`（此前工作区未提交状态下 `lifecycle-165-stdout.txt` 的包装脚本 exit 1 仅为 `git diff --exit-code HEAD` 检测到未提交改动）。
- **远端 CI**：提交 `73a4b7c7`（`docs(terminal): record T8 clean-commit 165 rerun`，含 `cf39bda1` 全部 T8 测试、辅助、工作流与证据）推送后触发 `TERMINAL-T6 04 UI security surface` **#30**（run `51619745967`，Node 22.23.5）：**success**。关键步骤结果全部 success：
  - `T7-3 deactivation toggle, guard and static tests`
  - `T7-3 real Chrome deactivation conflict matrix test`
  - `T7-4 external hint static and security regression tests`
  - `T7-4 real Chrome external hint test`
  - `T7-4 real Windows PowerShell conflict integration test`
  - `T8 integration static and security regression tests`
  - `T8 real Chrome real-Shell product E2E test`
  - `T8 real Chrome built preview terminal test`
  - `T8 real Windows fault and limit matrix test`
- 随后按用户指示将该分支合并到 `main` 并推送（保留 `--no-ff` 合并提交；不改版本号、不打 tag、未发布；DSH 关闭；终端默认关闭）。CI 记录提交仅追加文档与证据，不改变固定提交 `cf39bda1`/`73a4b7c7` 的测试结论；其后续文档提交触发的 CI 不改变上述 #30 结论，`main` 推送后其余主线工作流结果按实际运行另行核对，不在此冒充通过。
