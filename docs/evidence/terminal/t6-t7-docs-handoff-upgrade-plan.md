# T6/T7 终端证据文档专业化与交接升级计划

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`c6e5713e6cdca85377ca407a72a2386b51858996`（T7-1 CI 结果补记，工作区干净）
状态：**仅文档工程；不改生产代码、不改测试、不新增依赖、不改安全断言；未合并 `main`、未发布、DSH 关闭、终端默认仍关闭。**

## 1. 背景与目标

用户要求：T6/T7 各切片的证据文档要把工作细节写清楚、写专业；后续可能由其他模型或工程师接手，文档必须真实、可追溯、可执行。

现状评估（基线 `c6e5713e`）：

- 已有 16 份 T6/T7 Markdown（合计约 2339 行），覆盖设计、PRE、各切片计划/结果、依赖审计与收口汇总；证据目录保存了红测/首败/通过 TAP、真实 Chrome 摘要、门禁输出与 P0 摘要。
- 仍存在对“新接手者”不友好的缺口：
  1. **没有单一入口**：架构、端口、端点、错误码、常量、安全头、状态机、文件职责分散在多份计划/结果文档中，需要跨 10+ 文件拼装。
  2. **实现细节不足**：结果文档多为“做了什么/验证通过”的摘要，缺少关键函数/模块导出、数据流时序、失败语义与边界条件、测试构造方式与常见陷阱。
  3. **复现步骤不完整**：测试命令、环境变量（Windows `TEMP/TMP/TMPDIR`、`SPIKE_EVIDENCE`/`SPIKE_CHROME`）、固定提交 SHA、证据文件对应关系散落在各文档，缺少统一“如何复现”说明。
  4. **交接指引缺失**：下一步 T7-2..T7-4、T8、T9 的起点、必须保持的约束、易踩的坑没有集中成“操作手册”。
  5. **文档与代码交叉引用弱**：文档中提到的文件/符号未系统列明职责，代码变更后难以判断哪些文档需同步。

目标：

1. 新增一份**权威工程交接手册**：`docs/evidence/terminal/t6-t7-engineering-handbook.md`，作为后续模型/工程师的第一入口，覆盖架构、契约、源码地图、关键流程、状态机、测试与证据体系、已知偏离与残余风险、复现命令、继续工作的检查单。
2. 在关键总览文档顶部增加**文档地图/阅读顺序**，在 T6-1..T6-5、T7 总计划、T7-1 的结果/计划文档追加**工程交接注记**（具体代码入口、关键不变量、测试命令、证据与限制），保持历史结论与原始日志不变。
3. 所有新增内容必须**以仓库当前真实代码、契约、测试与证据为准**；不编造运行结果，不改写既有历史结论或首败记录；无法从仓库证实的细节不写。

## 2. 范围（只做文档）

### 2.1 新增

- `docs/evidence/terminal/t6-t7-engineering-handbook.md`：工程交接手册（见 §3 结构）。
- 本计划：`docs/evidence/terminal/t6-t7-docs-handoff-upgrade-plan.md`。

### 2.2 修改/追加（追加章节，不删既有内容）

| 文档 | 追加内容 |
| --- | --- |
| `t6-04-ui-design.md` | 顶部“相关工程文档与阅读顺序”提示块（指向手册、PRE、各切片证据、收口汇总） |
| `t6-0-implementation-pre.md` | 末尾“工程交接注记”：冻结契约在代码中的落点（模块/导出）、后续变更必须先评审的条目、T6 实际落地与 PRE 的差异索引 |
| `t6-closeout-summary.md` | 顶部文档地图；末尾“交接阅读顺序与工程手册入口” |
| `t6-1-security-surface-shell.md` | 末尾“工程交接注记”：安全头生成函数、Vite/Shell 装配点、静态与真实 Chrome 复现命令、不可放宽项 |
| `t6-2-host-api-console.md` | 末尾“工程交接注记”：9 端点/错误码/控制器组合、审批与关闭语义、进程集成测试构造、关键文件职责 |
| `t6-3-xterm-core.md` | 末尾“工程交接注记”：客户端/输入队列/xterm 控制器/视图层职责与不变量、真实 Chrome 交互测试前提、CSP/StrictMode/复制粘贴三项偏离索引 |
| `t6-4-lifecycle-recovery.md` | 末尾“工程交接注记”：重连/缺口/丢失/项目撤销状态链、停用守卫判定与 fail-closed 细节、88px 与 ARIA 检查方法 |
| `t6-5-security-closeout.md` | 末尾“工程交接注记”：扫描规则与例外边界、T13 负对照构造、PTY Worker 背压修复要点与回归命令 |
| `t7-05-project-binding-settings-plan.md` | 顶部/末尾“交接入口与切片落点（T7-1 已完成）”：已完成事实、T7-2..T7-4 起点与必须维持的契约 |
| `t7-1-project-binding-plan.md` | 末尾“实现对照（T7-1 已完成）”：计划条目 → 实际落点/测试/偏离（不重写计划原文） |
| `t7-1-project-binding.md` | 末尾“工程交接注记”：提示通道全链路、终端页默认选中算法、测试夹具构造、hash 变化的 Chrome 行为与限制 |
| `t6-3-xterm-dependency-audit.md` | 末尾“工程交接注记”：依赖锁定/复现审计命令与后续新增依赖流程（T7-2 起不改依赖） |

### 2.3 非目标

- 不改任何生产代码（`apps/**`、`plugins/**`、`packages/**`、`tools/**`）、不改测试文件、不改 CI 配置。
- 不改变既有测试断言、安全边界、CSP/Origin/审批/T13 约束。
- 不重修历史提交、不改写已有首败/CI 失败记录；仅追加真实说明与导航。
- 不合并 `main`、不发布、不打 tag、不启用终端、不触碰 DSH。

## 3. 工程手册结构（`t6-t7-engineering-handbook.md`）

1. **文档定位、状态与权威顺序**：代码/测试/CI 事实 > 证据文档 > 手册；当前分支/HEAD、未合并/未发布、默认关闭。
2. **系统规则总览**：方案 A 信任模型（独立回环 origin、精确 `frame-ancestors`、无 postMessage 桥、无令牌落入 Shell）、进程拓扑（Host / Shell / Terminal Vite 及端口）、启动参数与 dev 启动器链路。
3. **冻结契约**：
   - 启动参数（Host `--terminal`/`--terminal-origin` 成对、managed only；开发 `--terminal`/`--terminal-port`；`WS_*` 环境变量）。
   - 端点表：`/api/terminal/guard` + 9 个 `/api/extensions/terminal/*`（方法、请求体、成功响应、主要错误码），以及鉴权链（token → Origin → Sec-Fetch-Site → token → 项目 read/write 授权 → 本机审批）。
   - 错误码 → HTTP → 固定中文文案映射。
   - 常量表（`maxActive=8`、`maxRecords=64`、缓冲 64 KiB、输入 4096 B、输出块 128 KiB、审批 60 s、关停 15 s、超时 1500 ms、输入队列 64 KiB、分块 4096 B、滚动回看 500 行等）。
   - 安全头精确值（终端页 CSP 含唯一放宽 `style-src 'self' 'unsafe-inline'`；Shell CSP `frame-ancestors 'none'; frame-src …` + `X-Frame-Options: DENY`；终端页无 XFO/ACAO）。
   - 项目提示契约（`normalizeTerminalProjectHint` / `terminalProjectHash` / `parseTerminalProjectHash`；容量 128；禁止 `/ \ :` 与控制字符；仅规范形式接受）。
4. **源码地图**：按层列出关键文件与职责：
   - 契约层：`packages/contracts/terminal.ts`、`terminal-origin.ts`、`terminal-binding.ts`、`types.ts`（`BottomPanelInput`）。
   - Host 终端：`terminal-wire.ts`、`terminal-extension.ts`、`terminal-console.ts`、`terminal-startup.ts`、`startup-args.ts`、`server.ts`、`local-host-extensions.ts`、`main.ts`；下层既有 T4/T5 模块（gate/supervisor/lifecycle/shutdown-policy/worker/owner/PTY 适配器/本机审批）。
   - Shell：`registry.ts`（默认 `activate:false`、停用守卫接线）、`terminal-guard.ts`、`bottom-panels.ts`、`BottomDock.tsx`/`BottomPanelContent.tsx`、`CapabilityContext.tsx`、`plugins/terminal/client.tsx`、`terminal-frame.tsx`。
   - 终端页：`apps/terminal/src/{App.tsx,terminal-client.ts,terminal-input.ts,xterm-controller.ts,components/*,styles.css}`、`vite.config.ts`、`index.html`。
   - 开发启动器：`tools/dev/v01-config.mjs`、`v01-launcher.mjs`。
5. **关键流程（时序/状态）**：
   - 启动与可用性判定：`status` → 前端屏幕状态（loading/disabled/unavailable/ready）。
   - 新建：`create` → `pendingApproval` → 本机原生对话框 → `starting` → `running`；`operationId` 重放/冲突；`BUSY`；`CAPACITY`。
   - 接入与输出：`attach` NDJSON 帧顺序（attached → buffer → output* / state* → closed）、`seq` 连续性与 `gap` 判定（`totalOutputBytes > bufferBytes`）、64 KiB 环形缓冲裁剪（UTF-8 安全尾部截断）。
   - 输入/中断/尺寸：`TerminalInputQueue`（4096 B 分块、64 KiB 上限、accepted:false 背压重试 60 ms）、`resize` 2–500×2–200、`interrupt` 零字节。
   - 重连/失联：`TerminalViewport` 断线重试 800 ms、`ERR_TERMINAL_NOT_FOUND` 复查列表 → `lost`、`ERR_TERMINAL_DISABLED/FORBIDDEN` → failed、`closed` 后刷新一次、`attach` 首帧 reset xterm 防重复追加。
   - 关闭/清理：`closeSession` 幂等、`closeJob` 复用、`released`/`unconfirmed` 两种 cleanup、Host `close()` 未确认抛错、PID 清理语义沿用 T5。
   - 停用守卫：Shell `setEnabled(false)` → `POST /api/terminal/guard`（1.5 s 超时）→ 空闲/未启用允许；忙碌/未知/网络失败/畸形 fail-closed；`canDeactivate` 同步保守判断；`noteActivated` 记录。
   - 项目提示：`BottomDock` 传 `activeProjectId` → `renderBottomPanelSafely` 白名单 → `TerminalFrame` 生成 `#project=` → 终端页解析 → 与 Host `projects` 精确匹配 → 新建面板默认值（用户手改后不被覆盖）；已有会话不变。
   - 设置（T7-2 计划，尚未实现）：手册标注“计划中/T7-2 待实现”，避免误认为已有。
6. **测试体系与复现**：
   - 测试分层（纯契约/静态静态扫描/真实进程/真实 Chrome/T5 夹具回归/P0 全量）。
   - 命令：各套件 `node --experimental-strip-types --test …` 文件清单；真实 Chrome 需 `SPIKE_CHROME` + `SPIKE_EVIDENCE`；165 生命周期脚本需 `GITHUB_SHA`/`GITHUB_RUN_ID`/`GITHUB_RUN_ATTEMPT`/`RUNNER_TEMP` 与 PowerShell 5.1 环境变量；P0 需 Windows Temp 环境变量。
   - 固定提交证据规范（SHA、红测 TAP、首败、通过 TAP、summary、gates、P0 摘要、CI 运行号）。
   - 常见陷阱：Chrome 上下文重建（iframe src 去掉 hash 会导航）、xterm 内联样式、StrictMode 双挂载、PowerShell 提示符显示 cwd 不等于 UI 泄漏、本机 Node 版本与固定版本断言、Windows 临时目录/GBK 编码、残留 Chrome 配置目录与 165 夹具文件清理。
7. **已知偏离、缺陷与残余风险**：T6-3 CSP/StrictMode/复制粘贴；T6-4 guard 五字段；T6-5 PTY Worker 背压修复；T7-1 hash 导航行为；审批替身与真实弹窗的边界；T7 记录。
8. **后续工作交接**：
   - T7-2..T7-4 起点、必须保持的断言/扫描规则、需新增的测试；T8/T9 路线；禁止动作清单（不合并 main、不发布、不默认启用）。
   - 每次动手前流程（先写切片计划 → 提交 git → 红测 → 实现 → 固定提交 → 证据 → 推送 → 等 CI → 补记）。
9. **文件/证据索引**：每份证据文档与对应验证目录、关键文件名。
10. **术语表**：origin、gap、backpressure、approval gate、principal key、fail-closed、reconciliation 等。

## 4. 执行与提交顺序

1. 提交本计划（仅文档）。
2. 编写手册并提交 `docs(terminal): add T6/T7 engineering handbook`。
3. 逐篇追加“工程交接注记/文档地图”，每批 3–4 份提交一次，便于审阅；全部为追加，不改既有结论。
4. 全量校验：
   - `git diff --check`；
   - 文档内引用的文件路径/符号存在性核对（脚本检查或人工 grep）；
   - 只改动 `docs/evidence/terminal/**`，确认无生产代码/测试/CI 变更；
   - 推送分支，观察并补记 `TERMINAL-T6 04 UI security surface` CI 结果（文档提交也走同一工作流；若失败按规则保留首败，不通过放宽断言处理）。
5. 更新 `t6-closeout-summary.md` / `t7-05-project-binding-settings-plan.md` 的索引（如未在步骤 3 完成）。

## 5. 验收标准

- 手册内容与仓库真实实现一致：端点/错误码/常量/安全头/文件/测试命令均可在代码或既有证据中核对。
- 所有既有证据文档的历史结论、首败、CI 记录保持原样，仅追加导航/交接章节。
- `docs/evidence/terminal/` 之外无改动；`git diff --check` 通过。
- 新接手者仅凭手册 + 一份切片计划即可知道：当前状态、不能碰的红线、代码在哪里、测试怎么跑、证据在哪里、下一步从哪里开始。

## 6. 执行调整（2026-12-23，按用户指示）

- 用户指示：**不另起新的手册体系，直接按原项目风格在现有文档上把细节写清楚、写专业即可**。
- 实际执行改为：不新增 `t6-t7-engineering-handbook.md`；在 `t6-04-ui-design.md`、`t6-0-implementation-pre.md`、`t6-closeout-summary.md` 追加索引/实现状态/契约落点，在各切片结果文档（T6-1..T6-5、T7-1）末尾追加“工程交接注记”，在 T7 总计划与 T7-1 计划末尾追加“执行状态/实施对照”。
- 本节之前的 §3 手册结构仅作为内容清单参考，不再创建独立文件；所有内容仍保持真实、可追溯到代码/测试/证据，不修改历史结论与首败记录。

## 7. 执行结果与 CI 记录

- `9dcbce63`：本计划（仅文档）。
- `a66a4a18`：13 份 T6/T7 证据文档追加“工程交接注记/实施对照/实现状态索引/契约落点”，共 +419 行；未改生产代码、测试、CI 或既有历史结论；`git diff --check` 通过。
- CI：`TERMINAL-T6 04 UI security surface` **#18（`a66a4a18`，run 51375880062）success**（2026-12-23）。
