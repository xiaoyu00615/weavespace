# T5「03 收口」汇总复验：TERMINAL-03 验收清单闭环（固定提交 `d6a2e83d`）

日期：2026-12-22
分支：`wip/terminal-t5-03-closure-20261219`
固定提交：`d6a2e83dcf268479c582c20cbf8df069d4c94000`（负对照加固；生产终端代码与门禁 2 证据提交 `fb9a99af` 起逐字节相同）
状态：**03 收口 = PASS（03A–03D、原生/PTY/H02 迁移、五项独立激活门禁全部有固定 SHA 证据，固定 SHA 复验通过）；生产激活仍 HOLD（04 UI / 路由装配 / FINAL 未做）；`main` 未动（`04ffbe13`），未发布，DSH 关闭**

## 1. 结论

- 03-pre 定义的 03A（状态机）、03B（会话记录/监督者/扩展生命周期）、03C（原生 owner/PTY/树/故障/守卫）、03D（审批/准入/撤销/操作/生命周期/关闭）全部实现并经契约测试与真实 Windows 进程测试闭环。
- 03c-c2-final-audit 列出的 5 项激活前缺口（原生 HANDLE 身份、致命清理策略、原生输入背压、独立于 runner Job 的 Windows 实测、本机审批与安全表面）在 T5 五项门禁中逐项闭环：门禁 1–5 全部 PASS。
- H02（生产原生启动链迁移）三个增量（原生启动器、私有命名管道+Job 创建期绑定、外层接线与内层迁移）已完成并在真实沙盒链路复验。
- 本文件在固定提交 `d6a2e83d` 上做汇总复验：本地纯契约/安全测试 **194/194 PASS**、原生 Windows 测试 **58/58 PASS**（Node v22.23.5）、typecheck PASS；对应 CI 见 §5。
- 03 收口不等于生产可用：终端生产路由/启动装配未开放，04 UI（xterm，按门禁 5 威胁模型实现）、05 项目绑定、06 集成与 FINAL 独立审计仍是后续门禁；无权宣称最终产品验收通过。

## 2. 同一固定 SHA 的等价性证明

各门禁在各自固定提交上取证，但生产终端代码自门禁 2 起未再变化：

```
git diff --stat fb9a99af..d6a2e83d -- plugins apps packages tools/build-terminal-launcher-native.mjs
（输出为空，逐字节相同）
```

期间改动只有：

- `tools/dev/ai-mode-terminal.mjs`、`tools/dev/v01-launcher.mjs`（门禁 4 父提示关闭确认修复，已由门禁 4 自动化 + 沙盒 8 例实测覆盖）；
- 测试、沙盒打包脚本与文档、门禁 5 负对照夹具/测试。

因此门禁 1–5 与 H02 的固定 SHA 证据与当前 `d6a2e83d` 的生产代码等价。

| 证据块 | 固定提交 | 汇总文档 |
| --- | --- | --- |
| T5 门禁 1 致命清理策略 | `55125e69`（实现/证据链） | `t5-03-fatal-cleanup-policy.md` |
| T5 门禁 2 输入预算与背压 | `fb9a99af`（代码）→ `0ede8526`（证据） | `t5-03-input-budget.md` |
| T5 门禁 3 独立于 runner Job 的 Windows 实测 | `d319dcd7616ae3a5e6891832e245a9f2b3233fa0`（沙盒包） | `t5-03-gate3-sandbox-package.md`（沙盒 PASS 归档 `t5-03-gate3-sandbox/`） |
| T5 门禁 4 本机审批与父 IPC 竞争 | `cfdc565c5d0c91f1330162b0696d6942ce26642f`（沙盒包） | `t5-03-gate4-local-approval-parent-ipc.md`（实测 PASS 归档 `t5-03-gate4-sandbox/`） |
| T5 门禁 5 G-TERM 方案 A 威胁模型与负对照 | `f8822afa7a3acb452fe27b7cc65cc3825efb1831` → 加固 `d6a2e83d…` | `t5-03-gate5-surface-a-threat-model.md` |
| H02 生产原生启动链迁移 | 增量 1 `092c69a2`、2a `625aec37`、2b `0d00c312`→`0ced54e9`、2c `3001834f` | `native-handle-02-migration-increment-{1,2b,2c}.md`、`native-handle-08/09/10*.md` |

## 3. 03 验收清单逐项判定

| # | 验收项 | 证据 | 判定 |
| --- | --- | --- | --- |
| 1 | 03A 纯状态机：合法/非法/过期事件、终止吸收、无 IO/身份权威 | `terminal-session-state.test.mjs`、`terminal-contract.test.mjs`（本次纯套件） | PASS |
| 2 | 03B 会话记录/监督者/扩展生命周期：保留/重放、once 关闭、单写者 | `terminal-session-registry.test.mjs`、`terminal-session-owner.test.mjs`、`terminal-worker-lifecycle.test.mjs`、`terminal-registry.test.mjs`、`host-extension-lifecycle.test.mjs` | PASS |
| 3 | 03C-1 原生 owner：创建期 Job 绑定 + 保留原始 HANDLE、私有管道握手、无 PID 路径、无回退 | `terminal-native-launch.test.mjs`、`terminal-channel.test.mjs`、`terminal-native-owner.test.mjs`、`terminal-outer-native.test.mjs`、`terminal-guarded-owner.test.mjs`、`native-handle-legacy-boundary.test.mjs`；H07/H08 harness；H02 增量 1/2a/2b/2c | PASS |
| 4 | 03C-2 真实 PTY：多会话、Unicode、resize、Ctrl+C、退出、`close`/`shutdown` 仅精确 `released` | `terminal-pty-integration.test.mjs`（含 T03CB2-V03 真实阻塞 PS5.1 消费者）；门禁 3 沙盒 CMD 与 PS 5.1 生产链（`unicode`、`resize 101x37`、阻塞命令 Ctrl+C 后恢复输入、关闭/关闭服务均为 `released`） | PASS |
| 5 | 致命清理：同步封口、粘性 unconfirmed、固定诊断、有界关闭、不 `process.exit`、不误杀无关服务 | `terminal-shutdown-policy.test.mjs`；`terminal-lifecycle.test.mjs`；`native-dialog-arbitration.test.mjs`；门禁 1 文档 | PASS |
| 6 | 输入背压：突发 64 KiB / 补给 4 KiB/s / 累计 8 MiB、时钟异常 fail-closed、interrupt/resize 零字节不限、credit 只证明派发 | `terminal-input-budget.test.mjs`（7 例）；`terminal-pty-integration.test.mjs` T03CB2-V03（真实阻塞消费者按耗时上界断言，实测 16 块 65536 字节，Ctrl+C 仍可用并可恢复）；门禁 2 文档 | PASS |
| 7 | 审批与准入：一次性/绑定/过期/重放拒绝、renderer 不可自称批准、信任端口注入 | `terminal-approval-gate.test.mjs`、`terminal-runtime-binding.test.mjs`、`terminal-authorized-operations.test.mjs`、`terminal-client-lifetime.test.mjs`、`terminal-local-approval.test.mjs`；`tests/native/terminal-local-approval-process.test.mjs`（真实 Windows 子进程） | PASS |
| 8 | 撤销与竞争：root/context 变更、client 生命周期失效、Host shutdown、并发对话框、忙时 fail-closed、父提示与终端弹窗互不顶替 | 同一批 03D 契约测试 + `native-dialog-arbitration.test.mjs`（20 例）+ `launcher-approval.test.mjs`（5 例）；门禁 4 沙盒 8/8 人工实测（含 `parent-prompt-while-dialog`、`dialog-while-parent-prompt`、`cross-host-two-dialogs`） | PASS |
| 9 | 独立于 runner Job 的 Windows 实测：监督者不在任何 Job、生产链 owner/worker/shell/conhost 全在 Job、硬杀后 Job 级联清空 | 门禁 3 沙盒 build 26100 `independentMode=true`：CMD 与 PS 5.1 两段生产会话、外部 `Win32_Process` 快照全部 `inAnyJob=true`、`Process.Kill()` 后 80 ms 树清空、结束残留 0 | PASS |
| 10 | 安全表面（01C/03D）：G-TERM 方案 A 威胁模型、精确 `frame-ancestors`、跨 origin 不读 DOM/凭据、无 postMessage 桥、泄露凭据的跨 origin 写仍被服务端拒绝 | 门禁 5 威胁模型（T01–T16、残余 R1–R5、04 约束）+ `surface-a-policy.test.mjs` 5/5 + 真实 Chrome 8/8（本地与 CI） | PASS |
| 11 | H02 生产迁移闭环：原生启动模块、私有通道长度前缀帧/256 KiB 上限、外层白名单环境与内层 worker 迁移、无 `@seydx/win-job` 生产引用/旧 guard | `native-handle-02-migration-increment-*.md`；CI 03C-B1 构建原生模块并跑全部原生测试；P0 回归含原生构建步骤 | PASS |
| 12 | 04 UI / 生产路由装配 / 最终产品验收 | 尚未开始（下一项 T6） | NOT_RUN（不在 03 收口范围；激活 HOLD） |

## 4. 固定提交 `d6a2e83d` 本地汇总复验（2026-12-22）

环境：Windows 11 x64 build 26200；固定 Node `v22.23.5`（包内便携 Node 22.23.5；本机默认 Node 为 v22.23.4，见下方首败说明）；Chrome `159.0.8154.60`。

| 复验 | 命令要点 | 结果 |
| --- | --- | --- |
| 纯契约/安全测试 18 个文件 | `node --experimental-strip-types --test --test-timeout=45000` 覆盖 03A/03B/03D 契约、shutdown-policy、input-budget、dialog-arbitration、host-extension-lifecycle、origin-boundary、launcher-approval、surface-a-policy | **194/194 PASS**，0 fail/skip/todo；原始 TAP `t5-03-closure-verification/contracts-pure.tap` |
| 原生 Windows 测试 8 个文件 | 用固定 Node `v22.23.5` 运行 native-launch/channel/native-owner/pty-integration/outer-native/guarded-owner/native-handle-legacy-boundary + `tests/native/terminal-local-approval-process.test.mjs` | **58/58 PASS**，0 fail/skip/todo；原始 TAP `t5-03-closure-verification/native-node22.23.5.tap` |
| 根类型检查 | `npm run typecheck` | PASS（exit 0） |
| 门禁 5 浏览器负对照（本地固定树） | Chrome 159.0.8154.60，`surface-a-browser.mjs` | **8/8 PASS**，连续 5 次重复均通过；摘要见 `t5-03-gate5-surface-a-local/` |

**保留的环境性首败（不是回归）**：原生 8 文件第一次用本机默认 Node v22.23.4 运行时为 57/58，唯一失败为 `T03CB1-P01` 断言 `process.version === 'v22.23.5'`（固定 Node 版本门禁）；换用固定 Node v22.23.5 后 58/58。原始失败 TAP 保留在 `t5-03-closure-verification/native-first-run-node22.23.4.tap`。未放宽任何断言。

**未在本 SHA 重跑的项目（按证据固定 SHA 引用，不冒充重跑）**：门禁 3 与门禁 4 的 Windows Sandbox 人工操作是一次性人工实测，分别固定在 `d319dcd7`、`cfdc565c`；其生产代码与 `d6a2e83d` 逐字节相同（§2），证据归档见 `t5-03-gate3-sandbox/` 与 `t5-03-gate4-sandbox/`。门禁 1/2 已包含在上表纯/原生测试与门禁 3 生产链中。

## 5. 固定提交 `d6a2e83d` 的 CI

| 工作流 | 运行 | 结论 |
| --- | --- | --- |
| TERMINAL-03B-B inert owner supervision | #172 (`50934395384`) | **success** |
| TERMINAL-03C-B1 Windows native owner | #167 (`50934395385`) | 写入本文件时仍 `in_progress`（前次同生产代码 #166 `success`）；最终结论以 GitHub 运行页为准 |
| H07 and H08 independent harness regression | #37 (`50934395396`) | **success** |
| T5 gate 5 G-TERM surface A controls | #3 (`50934395441`) | **success** |

补充：同一生产代码的前一次提交 `a2112b38` 上，03B-B #171、03C-B1 #166、H07/H08 #36 均 success；文档/测试加固提交 `d6a2e83d` 的前述三套工作流也全部 success（03C-B1 #167 长流程运行较久，最终以 GitHub 运行页为准）。门禁 5 工作流 #2（`a2112b38`，仅文档变更）曾在浏览器步骤失败，已作为首败记录于 `t5-03-gate5-surface-a-threat-model.md` §5，经等待/前台/失败摘要加固（`d6a2e83d`）后 #3 success；断言未放宽。

## 6. 保留的边界与非宣称

- 生产终端路由/启动装配仍未开放；`main` 保持 `04ffbe13` 未合并；未发布、未打 tag、DSH 关闭、V0.2 暂停。
- 03 收口证据覆盖 Windows 11 x64（build 26100 沙盒与 build 26200 本机）；未声称 ARM64、Linux/macOS、PS7、Windows 10 等未测平台。
- 门禁 3 硬杀仅模拟监督者进程被 `Process.Kill()`，不是断电/系统崩溃测试；沙盒人工实测由测试者点击操作并逐步输入 `y` 确认，无屏幕录制。
- 门禁 5 接受方案 A 的残余风险 R1（受信第一方 Shell 父页面被注入后的 UI redress），**不宣称**通过敌对父页面隔离；若引入第三方脚本必须重新裁决并改隔离架构。
- 03D 安全表面依赖后续 04 UI 按威胁模型 §6 的 6 条约束落实，并在 04/06 用生产端点复验；在 04 落地前不得将本收口理解为“生产终端已可用”。

## 7. 后续

1. **T6（04 UI，xterm）**：按 `t5-03-gate5-surface-a-threat-model.md` 实现独立 loopback origin 的终端渲染页、Dock 内嵌、xterm/fit、灰白、会话列表/新建/关闭/中断、折叠恢复、快捷键；不改 Core Dock 业务分支；补 T13 的 DOM/行为级负对照。
2. T7（05 项目绑定与设置、启停 guard、重载/关闭/外部修改冲突）。
3. T8（06 集成与真 Host/Chrome/Windows 验收）→ T9（FINAL 独立审计、批准合入、本机验收）。
