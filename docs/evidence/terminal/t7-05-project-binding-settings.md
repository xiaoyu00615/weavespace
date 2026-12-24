# 05 切片（T7 项目绑定、设置与收口）实施总览与交接索引

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
范围：`docs/evidence/terminal/t7-05-project-binding-settings-plan.md` 定义的 T7-0..T7-4
状态：**T7 全部切片已完成并推送；实现/测试固定提交、各切片证据与远端 CI 记录完整；T7-4 CI #28 success。未合并 `main`、未发布、未打 tag、未改版本号、DSH 关闭、终端默认关闭。**

## 1. 05 切片目标与不变边界

在方案 A（终端页独立 loopback origin 默认 `127.0.0.1:5196`、Shell 仅通过 CSP `frame-ancestors`/`X-Frame-Options` 与精确 `frame-src` 嵌入、无 `postMessage` 桥、令牌仅在终端页闭包、无跨源存储）与 T6-1..T6-5 已冻结边界不变的前提下，T7 完成四类用户可见改进：

1. 项目绑定提示（T7-1）：Shell 当前项目经非敏感 `activeProjectId` 白名单透传到终端 iframe hash，仅作默认选中提示，不是授权；
2. 设置与持久化（T7-2）：四项非敏感 `TerminalSettings` 经固定文件 `terminal-preferences-v1.json` 持久化，设置面板与 xterm 即时应用；
3. 启停细化与冲突矩阵（T7-3）：Shell 停用后二次 guard 复核与失败回滚；多 Shell 页面/待审批/关闭中/重启用矩阵；
4. 外部修改提示与收口（T7-4）：固定提示文案在终端空态与新建面板显示；真实终端改文件 → Shell 保存冲突/显式刷新/回收区排除的真实集成证据；总收口归档。

贯穿全部切片的冻结约束：

- 不新增依赖、远程资源、CDN、`postMessage` 桥、父页面写桥或跨源存储；不放宽 CSP/Origin/`Sec-Fetch-Site`/令牌/审批/T13 约束（仅 T6-3 既有的 `style-src 'self' 'unsafe-inline'` 唯一最小放宽）。
- 项目提示、设置、外部提示均**不是授权**；所有 create/write/resize/interrupt/close 仍逐请求校验，Host 端点不因设置或提示放宽。
- 不合并 `main`、不发布、不打 tag、不改版本号、DSH 保持关闭、终端生产默认关闭（需 `--terminal --terminal-origin` 且插件偏好启用）。

## 2. 切片索引（计划 → 实现 → 证据 → 结果）

| 切片 | 计划提交 | 实现/验证固定提交 | 结果文档与证据目录 | 备注 |
| --- | --- | --- | --- | --- |
| T7-0 总计划 | `7a5c369e` | — | `t7-05-project-binding-settings-plan.md` | 先于任何 T7 代码 |
| T7-1 项目绑定通道 | `85500730` | `aeaff9c8`（实现） | `t7-1-project-binding-plan.md`、`t7-1-project-binding.md`、`t7-1-project-binding-verification/` | 真实 Chrome 5/5；hash 仅允许 `/#project=<编码ID>`；CI #15/#18 成功 |
| T7-2 设置与持久化 | `11a03a68` | `b34de727`（实现）、`68c5a4c9`（`CT-11e` 等价修订） | `t7-2-settings-persistence-plan.md`、`t7-2-settings-persistence.md`、`t7-2-settings-persistence-verification/` | 四字段设置、固定文件存储、`settings`/`settings-save`、设置面板；真实 Chrome 4/4；真实进程 T72-P01；CI #21 成功（run `51388524788`） |
| T7-3 启停细化与冲突矩阵 | `e9217518`、`205b45f8`（澄清） | `cffdd326`（实现） | `t7-3-deactivation-conflict-plan.md`、`t7-3-deactivation-conflict.md`、`t7-3-deactivation-conflict-verification/` | 二次 guard 复核 + 回滚（`terminal-deactivation.ts` + 注册表接线）；真实 Chrome 6/6；CI #25 成功（run `51397655461`） |
| T7-4 外部修改提示与收口 | `51f1ea1d` | `054fd887`（实现）、`7f9ddf7b`（证据/收口/工作流） | `t7-4-external-hint-closure-plan.md`、`t7-4-external-hint-closure.md`、`t7-4-external-hint-closure-verification/` | 固定文案 + `ExternalChangeHint.tsx` + 空态/新建面板；真实 Chrome H01 1/1；真实终端集成 `T74-CONFLICT-01` 1/1；CI #28 成功（run `51611471386`） |

## 3. 交付摘要

### T7-1 项目绑定通道

- `packages/contracts/terminal-binding.ts` 新增 `normalizeTerminalProjectHint`、`terminalProjectHash`、`parseTerminalProjectHint`；`BottomPanelInput.activeProjectId` 经生产白名单透传；iframe `src = terminalOrigin + '/'` 或 `terminalOrigin + '/#project=<编码ID>'`。
- 终端页只作为“默认选中项目”提示：合法提示更新默认值且不重载；非法/无提示回退第一项；Host 仍拒绝未授权项目创建。真实 Chrome `P01–P05` 通过（含 hash→hash 不重载、hash→无 hash 导航后重连）。

### T7-2 设置与持久化

- `TerminalSettings`（`defaultProfileId`、`followActiveProject`、`fontSize 12–20`、`cursorBlink`，默认 `{null, true, 13, false}`）、`TERMINAL_SETTINGS_LIMITS`、保存失败 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`（503，固定文案“终端设置无法保存，请稍后重试”）。
- `plugins/terminal/host/terminal-settings.ts` 仅读写受信 `storeDir` 下固定文件 `terminal-preferences-v1.json`（上限 512 B、`.tmp` 替换、串行写、损坏回退默认、无 `storeDir` 时仅内存、无日志）；`settings` / `settings-save` 复用逐请求 Origin/`Sec-Fetch-Site`/令牌/授权校验。
- 终端页设置面板与 `terminal-client.ts` 新增 `settings`/`saveSettings`；保存成功才应用，失败保留旧值；字号/光标闪烁即时应用到已有与新建会话；设置读取/保存不授予执行权限。
- T6-5 扫描只对 `terminal-settings.ts` 放行固定文件读写并加结构断言；`tests/suites/11-architecture.test.ts` `CT-11e` 做同口径唯一文件豁免并断言“仅该文件导入 fs”。

### T7-3 启停细化与冲突矩阵

- Shell 停用终端插件并在 `runtime.deactivate` 成功后再次 `guard.check()`；二次 busy/unavailable/异常时恢复偏好并（若原为 `ACTIVE`）重新激活插件，返回 Shell 本地固定错误：
  - `ERR_TERMINAL_DEACTIVATE_RACE`（已取消停用，请核对后重试）
  - `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`（停用结果未确认，请刷新核对）
- 新增无 DOM/React 的纯模块 `apps/shell/src/capabilities/terminal-deactivation.ts` 并由 `registry.ts` 接线；不使用强制停用、不关闭 Host 服务、不改 Host 端点/guard 响应；Shell 本地错误不进入 HTTP 线错误枚举。
- 真实 Chrome 冲突矩阵 6/6：空闲停用→重启用空态无自动会话；重载后设置/默认项目/运行中会话输出重连一致；第二 Shell 页面共享 Host 计数被拒；待审批被拒且取消后可停用；`closing` 阻塞且释放后可停用；无令牌/路径/隐藏 IO。

### T7-4 外部修改提示与收口

- `TERMINAL_COPY.externalChangeHint` 固定文案；新纯展示组件 `ExternalChangeHint.tsx`（`terminal-external-hint`、`role="note"`）；在 `TerminalViewport` 空态与 `NewSessionPanel` 显示；新增常规提示样式；不改原生审批对话框文案与 T5 门禁 4 证据。
- 真实 Chrome `H01`：空态与新建面板文案精确、共 2 个锚点、无令牌/项目根泄露、无会话/审批/额外 API 请求、iframe 仍为 `/#project=project-a`。
- 真实集成 `T74-CONFLICT-01`（Windows x64、真实 Host + 真实 Windows PowerShell 5.1 + 生产 `createLiveClient` + 真实 `FileProjectStore`）：
  - 终端改写已打开文件后 Shell 保存返回 `CONFLICT` / `ERR_DOCUMENT_VERSION_CONFLICT`，磁盘保留终端内容、草稿不丢失且 `dirty`；
  - `readDisk` / `reloadDocument`（显式 `discardDraft`）读到终端版本，`previousDraft` 为 Shell 草稿；
  - `listTrash` 记录不含终端创建/删除的文件；关闭终端会话 `released` 且 guard 四项归零。

## 4. 安全断言等价保留说明

所有既有安全断言均保留；仅发生以下最小等价更新并各自记录在切片文档中：

| 切片 | 既有测试/约束 | 等价更新 | 记录位置 |
| --- | --- | --- | --- |
| T7-1 | `terminal-frame.test.mjs`、`terminal-contract.test.mjs`、`156-ui-f04-02-bottom-panel.test.ts` | 允许 `activeProjectId` 可选透传与合法 `#project=` hash；仍断言无 query/token/额外字段/`postMessage`；无提示仍为字面 `origin + '/'` | `t7-1-project-binding.md` |
| T7-2 | `t6-3-terminal-ui-static.test.mjs` | 新锚点与客户端 `settings`/`saveSettings` 断言；xterm 默认选项改为可配置断言，仍保留 `scrollback:500`、`allowProposedApi:false`、默认 `cursorBlink:false` 等禁令 | `t7-2-settings-persistence.md` |
| T7-2 | `t6-5-log-storage-scan.test.mjs`、`11-architecture.test.ts`（`CT-11e`） | 仅对 `terminal-settings.ts` 的固定文件读写/`node:fs` 导入做唯一最小豁免，并增结构断言；其他文件与浏览器存储/日志禁令不变 | `t7-2-settings-persistence.md` |
| T7-4 | 无既有测试修改 | 新增静态/浏览器/真实进程测试；T6-5 扫描与架构边界保持原样 | `t7-4-external-hint-closure.md` |

## 5. 全套回归与 CI 汇总

各切片固定提交上的本地验证摘要（原始 TAP/日志在各切片 `*-verification/` 目录）：

| 项目 | T7-1 | T7-2 | T7-3 | T7-4 |
| --- | --- | --- | --- | --- |
| 切片聚焦纯/静态 | 12/12 | 42/42 | 27/27 | 30/30 |
| 终端纯回归 | 292/292 | 334 中 333 过（已知本机 Node 版本断言） | 345 中 344 过（同左） | 350 中 349 过（同左） |
| 架构测试 / 开发启动器 | 通过 | 6/6、9/9 | 6/6、9/9 | 6/6、9/9 |
| 真实进程 | 既有通过 | 2/2（含 T72-P01） | 既有通过 | 3/3（新 `T74-CONFLICT-01` + 既有 2 项） |
| 真实 Chrome 新用例 | T7-1 5/5 | T7-2 4/4 | T7-3 6/6 | T7-4 H01 1/1 |
| 165 Shell 生命周期 | 16/16 | 16/16 | 16/16 | 16/16 |
| 全量 P0 | 3561 = 3558/0/2/1 | 3561 = 3558/0/2/1 | 3561 = 3558/0/2/1 | 3561 = 3558/0/2/1 |
| typecheck / 构建 / diff check | 全 0 | 全 0 | 全 0 | 全 0 |

> 终端纯回归唯一失败固定为本机 Node `v22.23.4` 与既有断言/CI 版本 `v22.23.5` 不一致（`terminal-native-owner.test.mjs` T03CB1-P01）；CI 以 `22.23.5` 运行。

CI（`.github/workflows/terminal-04-ui.yml`，`TERMINAL-T6 04 UI security surface`，Node 22.23.5）：

- T7-1：CI #14 在纯文档提交上出现 T6-1 浏览器步骤失败（日志当时无权限下载，首败已如实保留）；#15、#18 均 **success**。
- T7-2：CI #21（run `51388524788`）**success**，T7-2 纯测试/真实 Chrome 及 T6 回归步骤全部成功。
- T7-3：CI #25（run `51397655461`，提交 `381d632c`）**success**，T7-3 纯测试/真实 Chrome 及 T6/T7 回归步骤全部成功。
- T7-4：新增 `T7-4 external hint static and security regression tests`、`T7-4 real Chrome external hint test`、`T7-4 real Windows PowerShell conflict integration test` 三步，位于既有 T7-3 步骤之后；CI **#28**（run `51611471386`，提交 `7f9ddf7b`）**success**，T7-4 三步与 T6/T7 全部回归步骤成功（明细见 `t7-4-external-hint-closure.md` §6）。

## 6. 首败、偏离与如实记录

- **T7-1**：真实 Chrome 发现 iframe 从合法 hash 变为无 hash 时会导航重建执行上下文；测试重绑上下文后通过，未改实现目标。
- **T7-2**：首次全量 P0 因实现环境 Git Bash 使用短 8.3 临时路径导致无关套件失败，并在基线复现；改用长路径后 3561/3561 通过；首败与架构测试 `CT-11e` 修订保留在 `t7-2-settings-persistence-verification/` 与 `t7-2-settings-persistence.md`。
- **T7-3**：实现前浏览器试跑发现 `D04` 审计假设不适用于真实 PowerShell 提示符；改为排除 xterm 屏幕子树后通过；测试自身输出标记的重复问题已修正并如实记录。
- **T7-4**：红测阶段测试自身禁用词误伤否定句与组件注释英文词，已修正测试断言/注释；真实 Chrome 基线红测按预期超时；`T74-CONFLICT-01` 在基线即通过（既有行为对照），实现后固定提交再次通过。
- 历史计划文档原文未改写；各切片实际实现与冻结决策的差异均记录在对应切片结果文档中。

## 7. 残余风险与不能声称的事项

- 方案 A 已接受的 R1–R5 残余风险不变；不宣称敌对父页面隔离、不宣称跨 Host 重启恢复终端会话/重放输入/逐字节还原屏幕。
- 本项目**不拦截**终端命令对项目目录的读写，**不自动合并/同步**编辑器草稿，**不自动**把终端创建/删除的文件移入回收区；仅通过固定提示告知用户外部修改可能触发编辑器既有冲突/刷新/回收区行为，并用真实集成测试验证这些既有行为。
- T7-3 的二次复核与回滚只保证用户可见结果与偏好/插件状态一致，不撤销已经执行的终端命令或磁盘改动；也不提供“一键结束全部会话并停用”或强杀会话。
- T7-4 的真实 Chrome 用例只验证提示 UI 与无泄漏；真实终端文件互操作由 Windows 真机进程集成测试覆盖，且审批使用确定性测试端口替代原生人工弹窗。
- 不包含分屏/最大化/搜索/主题切换/命令历史/PS7/Git Bash/WSL；不新增依赖或远程资源。
- `main` 未合并、未发布、未打 tag、版本号未改、DSH 关闭、终端默认关闭。

## 8. 交接结论

- T7-0..T7-4 的计划、实现、固定提交验证、证据目录与 CI 记录齐全；T6 全套回归与全量 P0 在固定提交上保持通过。
- 后续接手请先读 `t7-05-project-binding-settings-plan.md`（冻结计划与边界）及本文件；实现细节与原始证据从各切片结果文档进入对应 `*-verification/`。
- 下一步（如获明确批准）才进入 T8/T9；任何合并 `main`、发布、打 tag、改版本号或打开 DSH 的行为都需要用户单独批准。
