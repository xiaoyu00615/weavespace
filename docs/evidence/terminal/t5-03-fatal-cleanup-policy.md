# T5（03 收口）门禁 1/5：致命清理策略（Host shutdown policy）

日期：2026-12-19（代码）/ 2026-12-20（CI 复核）
分支：`wip/terminal-t5-03-closure-20261219`（从 `main` `04ffbe13` 起）
固定提交：代码 `cd6615ec`；工作流条件修复 `342824db`
状态：**本门禁 PASS（仅惰性策略与契约）；T5 其余 4 项未开始；生产路由未开放**

## 1. 范围与依据

排期 T5「03 收口：执行前置门禁清单」第 2 项「致命清理策略」；依据
`docs/evidence/terminal/03c-c2-final-audit.md` 的激活门禁 2：

> 需要可信的 Host 关闭策略、同步准入封口、有界关闭、显式 unconfirmed 诊断
> （不含终端原始内容/路径/凭据），以及人类可见的重启/退出处理；绝不能
> 仅凭进程退出就报告 released，也不能停掉无关服务；复用既有通用扩展 close
> 与 supervisor；不得由渲染器请求触发自动 `process.exit`。

本增量只新增一个**惰性**可信策略模块和契约测试。没有生产路由、没有启动装配、
没有真实终端执行、没有修改既有生命周期/supervisor 代码、没有新增依赖。

## 2. 新增内容

- `plugins/terminal/host/terminal-shutdown-policy.ts`
  - `createTerminalShutdownPolicy({shutdown, shutdownMs, scheduleDeadline})`：
    - `shutdown`：既有的终端生命周期 `shutdown` 端口（`createTerminalLifecycle`）；
    - `shutdownMs`：Host 外层关闭上界（安全整数 1..120000）；
    - `scheduleDeadline`：可信定时器端口；选项经 `exactData` 严格校验，不触发 getter。
  - **同步准入封口**：`shutdown()` 第一行把状态置为 `closing`，先于调用 owner；
    owner 同步看到 `status()==='closing'` 与 `diagnostic()==='closing'`。
    同一 promise 共享给重复/重入调用。
  - **有界关闭**：调用 owner 后由 `scheduleDeadline` 武装外层上界；定时器端口
    返回非函数、抛错或同步触发回调都立即按 unconfirmed 失败关闭（不阻塞）。
  - **严格判定**：只有 owner 结果经 `exactData(value, ['status'])` 精确匹配
    `{status:'released'}` 才返回 `released`；`unconfirmed`、畸形结果、带额外键、
    访问器、rejected promise、同步抛错、上界到期、调度器故障全部成为粘性
    `unconfirmed`——上界之后迟到的 released 也不能改写结论。
  - **固定诊断**：`diagnostic()` 只会返回四个冻结常量之一：
    `{status:'ready',restartRequired:false}`、`{status:'closing',restartRequired:false}`、
    `{status:'released',restartRequired:false}`、
    `{status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'}`。
    不含任何终端内容、路径、凭据或原始错误。
  - **通用 close 适配**：`close()` 仅在 released 时 resolve，否则抛出
    `Terminal cleanup incomplete`，与既有 `LocalHostExtension.close` 契约一致。
  - 模块本身**从不调用 `process.exit`**，不接触任何无关服务，也不暴露渲染器路由。
- `tests/spikes/terminal/contracts/terminal-shutdown-policy.test.mjs`：8 个用例
  （`T5-03-F01..F08`），其中 F07 用**真实** `createTerminalLifecycle` 组合
  （released 与 unconfirmed 两条路径），F08 用**真实** `createLocalHostExtensions`
  + 一个无关扩展验证 close 契约与隔离。

## 3. 红 → 绿 → 变异探针

1. **先红**：模块不存在时 8/8 失败（`ERR_MODULE_NOT_FOUND`），无其他意外错误。
2. **转绿**：实现后 8/8 通过；三个探针全部命中后还原复绿 8/8。

| 探针 | 故意破坏的语义 | 结果 |
| --- | --- | --- |
| A | 把 `state='closing'` 移到 owner 返回之后（破坏同步封口） | `T5-03-F02` 失败（owner 内看到 `ready`） |
| B | 去掉 `finish()` 的首次判定锁存（允许事后升级） | `T5-03-F04` 失败（上界到期后迟到 released 改写结论） |
| C | 调度器返回非函数时不再立即失败关闭 | `T5-03-F05` 失败（null 调度器仍走到 released） |

## 4. 本地门禁（Node v22.23.5，Windows 11 x64 build 26200）

| 项 | 结果 |
| --- | --- |
| 新契约 `terminal-shutdown-policy` | 8/8 |
| 相关既有契约（lifecycle 12、native-launch 9、channel 9、outer-native 8、guarded-owner 6、pty-integration 7、native-owner 9、legacy-boundary 3） | 71/71（含新契约） |
| `npm run test:p0` | 3560 tests：3557 pass / 0 fail / 2 skipped / 1 todo，exit 0 |
| `npm run typecheck` / `typecheck:apps` / `build:shell` / `git diff --check` | 全部通过 |

## 5. CI 记录（固定 SHA）

### 首次推送 `cd6615ec`（首败保留）

| 工作流 | Run | 结果 |
| --- | --- | --- |
| H07/H08 独立回归 | `50465450094` | success |
| 双平台 inert owner | `50465450143` | success（新增步骤 13「Terminal shutdown policy」在 Windows 与 Ubuntu 均通过） |
| Windows 原生 owner | `50465450153` | **failure**：步骤 7/15/16 失败，因为原生构建步骤 5/6 与 03D 回归步骤的 `ref_name` 条件尚未包含新分支，导致原生模块未构建（测试环境缺构建产物，不是断言失败） |

### 修复 `342824db`（仅工作流分支条件，无测试/断言改动）

把 `wip/terminal-t5-03-closure-20261219` 加入 `terminal-03c-b1-native-owner.yml`
（9 处）与 `terminal-03b-b-owner.yml`（6 处）既有的分支条件表达式；逐行核对括号平衡。
同 SHA 三条工作流全部 `success`：

| 工作流 | Run | 关键步骤 |
| --- | --- | --- |
| Windows 原生 owner | `50465809203` | 步骤 4–18 全部成功：原生构建+启动契约、通道、owner、PTY、独立重复、真实进程树、Ctrl+C 重复、PS5.1 锁定安装、故障注入、生命周期对照、外层契约、G2、AI/终端确认回归 |
| 双平台 inert owner | `50465809187` | Windows/Ubuntu 均成功：新增步骤 13（shutdown policy）、步骤 15 原生对话框仲裁契约与兼容性回归、Windows 的 canonical TEMP/根卷对照均通过 |
| H07/H08 独立回归 | `50465809201` | success |

`main` `04ffbe13`（PR #69/#70 合并提交）的 21 项 CI 检查也已全部 `success`。

## 6. 边界与 T5 剩余门禁

- 未合并 `main`、未发布、未启用 DSH；未开放任何终端生产路由或启动装配；
  未做真实终端执行或物理人工确认。
- T5「03 收口」清单：
  1. 原生输入/背压预算实测 — 已 PASS（`t5-03-input-budget.md`）；
  2. 独立于 runner Job 的 Windows 实测 — 已 PASS（`t5-03-gate3-sandbox-package.md` §5）；
  3. 本机审批与父 IPC 竞争 — 已 PASS（`t5-03-gate4-local-approval-parent-ipc.md` §6.1）；
  4. 01C/03D 安全表面 G-TERM 方案 A 威胁模型与负对照 — 已 PASS（`t5-03-gate5-surface-a-threat-model.md`）；
  5. 03 收口汇总复验与文档 — 已完成（`t5-03-closure-summary.md`，固定提交 `d6a2e83d`）。
- 之后才是 T6（04 UI）→ T7（05）→ T8（06）→ T9（FINAL 独立审计、批准合入、本机验收）。
