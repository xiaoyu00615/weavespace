# T5（03 收口）门禁 2/5：原生输入队列 / 背压预算实测

日期：2026-12-21
分支：`wip/terminal-t5-03-closure-20261219`（父提交 `55125e69`）
固定提交：`fb9a99af`
状态：**本门禁 PASS（输入预算与真实阻塞消费者实测）；T5 剩余 3 项未开始；生产路由未开放**

## 1. 范围与依据

排期 T5「03 收口：执行前置门禁清单」第 1 项「原生输入队列/背压预算实测」；
依据 `docs/evidence/terminal/03c-c2-final-audit.md` 激活门禁 3：

> PTY credits 只确认 JS/node-pty 写入派发，不确认内核或 shell 真正消费。需要可支持的
> 真实队列/背压边界，或显式的硬失败（fail-closed）累计/速率预算，并在阻塞消费者上
> 给出 paste、Ctrl+C、迟到写入与故障的证据；不得依赖 node-pty 私有不稳定字段。

本增量不修改 `node-pty`、不读取其私有字段、不新增依赖；只改 Host 侧可信端口与传输语义。

## 2. 事实核对（修复前）

- `createPtyHostPort` 的 16 个 credit 只限制“尚未收到 `inputAck` 的帧数”；
  worker 在调用 `terminal.write(text)` 后立即回 `inputAck`，而 node-pty 公共 `write`
  返回 `void`，没有内核/shell 消费回执。因此持续输入在阻塞消费者上可以无界排队。
- 实测还暴露一个既有缺陷：`packages/terminal-channel` 的 `send()` 直接返回
  `socket.write()` 的布尔值。Node 在超过 socket 高水位（约 16 KiB）时返回 `false`，
  但帧其实已被排队并会发出。Host 把它当成“没发出去”而返回 backpressure，
  调用方若重试会重复输入；worker 的 `send()` 甚至会因 `!channel.send()` 直接
  `fail()` 退出。首个 V03 红测只接受 3 个 4 KiB 分块即停止（3 帧排队后触发高水位），
  证实了该缺陷。

## 3. 实现内容

### 3.1 输入预算（`plugins/terminal/host/pty-host-port.ts` + `pty-wire.ts`）

默认值（导出常量，可信组合可注入覆盖，非法配置一律拒绝且不触发 getter）：

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `PTY_INPUT_BURST_BYTES` | 65536（64 KiB） | 令牌桶容量；等于 16 帧 × 4 KiB 的信用窗口 |
| `PTY_INPUT_REFILL_BYTES_PER_SECOND` | 4096（4 KiB/s） | 持续补给速率 |
| `PTY_INPUT_TOTAL_BYTES` | 8388608（8 MiB） | 每会话累计上限（硬上限） |

- 输入写入先扣令牌（按 UTF-8 字节数），再消耗序列号与发送；**整帧拒绝**时
  不扣令牌、不推进序列号，后续帧序号保持连续。
- 令牌不足返回 `false`（上层显示为 `backpressure`）；累计达到 8 MiB 后永久拒绝
  （fail-closed，用户需新开会话）；已排队的传输仍由 16 帧 credit 约束。
- `interrupt`（Ctrl+C）与 `resize` 为零字节控制，不消耗字节预算：字节被限流时
  Ctrl+C 仍可送达（仍受 credit 约束，避免跳过 credit 窗口）。
- 时钟（`now`）可注入；抛出异常、返回非有限/负数、或时间倒退都视为时钟故障并
  **粘性 fail-closed**（之后写一律拒绝，即使时钟恢复）；零字节控制不受影响。
- 快照 `port.budget()` 返回冻结对象（`burstBytes/refillBytesPerSecond/totalLimitBytes/
  totalUsedBytes/availableBytes/exhausted`），仅内部/测试使用，不暴露渲染器。
- 诚实边界：node-pty 没有消费回执，该预算保证的是“Host 交给 PTY 的字节量有界
  （突发 + 补给 ≤ 累计上限）”，不是“shell 已消费”的证明。阻塞消费者最坏可积压
  一个会话上限 8 MiB 后全部拒绝，而不是无限增长。

### 3.2 私有通道发送语义修复（`packages/terminal-channel/index.ts`）

`send()` 现在只在通道已关闭/协议故障时返回 `false`；帧一旦进入 socket 队列即返回
`true`（`socket.write` 的 HWM 布尔值不再外泄）。队列上界由协议层 credit（输入 16 帧、
输出 16 帧）与 `flush()` 共同约束；新增契约 `H02-C10` 验证 8×约 8 KiB 超过 HWM 的帧
全部返回 `true` 且 `flush()` 后对端全部收到。

## 4. 测试与红绿记录

- 新增 `tests/spikes/terminal/contracts/terminal-input-budget.test.mjs`：7 例
  （`T5-03-G01..G07`）：默认常量与快照、令牌桶/整帧拒绝/补给/累计上限、UTF-8 字节
  记账、非法配置、时钟故障与回拨粘性 fail-closed、拒绝不跳序号与 stop/abort、
  粘贴跨背压无丢失有序。
  - 首红：0/7 通过（缺常量、`budget()` 缺失、超额写入仍返回 `true`），均为语义失败。
  - 实现后：7/7 通过。
- `terminal-channel.test.mjs` 新增 `H02-C10`：红测失败（HWM 后 `send` 返回 false）→
  修复后 10/10 通过。
- `terminal-pty-integration.test.mjs` 新增真实阻塞消费者用例 `T03CB2-V03`
  （真实 PS5.1 + node-pty + 原生启动链）：
  1. `Start-Sleep -Seconds 30` 阻塞且不读输入，清理输出；
  2. 每 4 KiB 分块粘贴并等待 10 ms 让 inputAck 回流，记录接受块数/字节与耗时；
  3. 本机实测：接受 **16 块 = 65536 字节，耗时 269 ms**（本机日志
     `{"case":"input-budget-burst","acceptedChunks":16,"acceptedBytes":65536,"burstMs":269}`）；
  4. 再等 150 ms 后写入仍被预算拒绝（此时 credit 早已回流，拒绝来自字节预算）；
  5. 再等 1.1 s 后恢复接受（默认 4 KiB/s 补给）；
  6. 预算拒绝期间 `interrupt`（Ctrl+C）返回 `true`；关闭后迟到写入/中断均被拒绝，
     关闭结果为 `released`。
  - 首败记录：第一次 V03 在 `acceptedChunks=3` 失败（暴露通道 HWM 缺陷）；修复通道后
    第二次在 `acceptedChunks=15` 失败（此前阻塞命令消耗了少量预算，硬断言 16 过严）；
    改为按耗时测量上界断言后通过。最终 8/8 通过。

## 5. 变异探针（全部命中后还原）

| 探针 | 破坏点 | 捕获用例 |
| --- | --- | --- |
| A | `reserve` 不扣令牌（只累计不扣减） | G02、G03、G06 失败（通过 4/7） |
| B | 去掉累计 8 MiB 上限检查 | G02 失败（通过 6/7） |
| C | 时钟回拨不 fail-closed（直接放行） | G05 失败（通过 6/7） |
| D | 通道 `send()` 退回返回 `socket.write` 布尔 | C10 失败（另 C01/C09 连带失败，通过 7/10） |

还原后：预算契约 7/7、通道契约 10/10。

## 6. 本地门禁（Node v22.23.5，Windows 11 x64 build 26200）

| 项 | 结果 |
| --- | --- |
| 十个终端契约（预算 7、通道 10、lifecycle 12、shutdown policy 8、operations 14、outer 8、guarded owner 6、native owner 9、native launch 9、legacy boundary 3） | 86/86 |
| 真实 PTY 集成（含 V03） | 8/8 |
| 真实进程树 / 故障注入（pwsh 7） | 5/5、3/3 |
| `npm run test:p0` | 3560 tests：3557 pass / 0 fail / 2 skipped / 1 todo |
| typecheck / typecheck:apps / build:shell / `git diff --check` | 全部通过 |

## 7. CI 记录（固定 SHA `fb9a99af`）

| 工作流 | Run | 结果 |
| --- | --- | --- |
| Windows 原生 owner | `50835049634` | success；步骤 5–18 全过，其中步骤 8/9（PTY 集成 + 独立重复）含新的 V03 |
| 双平台 inert owner | `50835049910` | Windows 与 Ubuntu 均 success；新增步骤 14「Terminal input budget」均通过，步骤 13 shutdown policy、16 仲裁兼容性也通过 |
| H07/H08 独立回归 | `50835049746` | success |

## 8. 边界与 T5 剩余门禁

- 未合并 `main`、未发布、未启用 DSH；未开放终端生产路由/启动装配；未做物理人工确认。
- T5「03 收口」清单剩余：
  1. 独立于 runner Job 的 Windows 实测（生产原生启动链，非仅 H07/H08 原型；需 Windows Sandbox 人工执行）——已 PASS：固定提交 `d319dcd7`，Windows Sandbox build 26100 `independentMode=true`，见 `docs/evidence/terminal/t5-03-gate3-sandbox-package.md` §5；
  2. 本机审批与父 IPC 竞争（含跨 Host / parent-prompt 隔离裁决）；
  3. 01C/03D 安全表面问题按用户裁决闭环（已定 G-TERM 方案 A，需落威胁模型与负对照）；
  4. 03 收口汇总复验与文档。
- 之后才是 T6（04 UI）→ T7（05）→ T8（06）→ T9（FINAL 独立审计、批准合入、本机验收）。
