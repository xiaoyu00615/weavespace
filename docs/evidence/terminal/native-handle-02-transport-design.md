# NATIVE-HANDLE-02 生产迁移 · 增量 2a：私有管道传输方案与通道原语

日期：2026-12-19
分支：`wip/terminal-h08-independent-windows`（父提交 `92b90ae3`）
状态：增量 2a 本地门禁 PASS，CI 待推送；**尚未接线**（owner/pty 未改），H02a/H02b 仍为预期 RED。

## 1. 裁决：传输方案（任务书未决问题 1）

**采用命名管道（named pipe）+ 随机令牌握手 + 长度前缀 JSON 帧**，不使用换用 Node 内部字段，不做 PID 身份判断：

- **地址**：`\\.\pipe\weavespace-terminal-<随机 hex>`（每通道新名字）；令牌另给 32 字节随机数（hex）。
- **握手**：子进程连上后第一帧必须是 `{kind:'terminal-channel-hello', token}`；父端用 SHA-256 摘要 + `timingSafeEqual` 比较，不匹配/超时/首帧畸形即销毁连接并拒绝 `accept()`。
- **帧格式**：4 字节大端长度 + UTF-8 JSON；单帧上限 256 KiB（与 H08-04A 控制帧上限一致）；0 长度、超限、非法 JSON、非对象一律协议故障并销毁连接。
- **为何不用继承句柄**：Node 公开 API 不能把继承的 OS HANDLE 直接包成流（需要 `_open_osfhandle`/私有字段）；命名管道用公开的 `net` 即可，父子两端同一实现。
- **身份边界**：通道不按 PID 识别对端；Job 绑定/终止仍只走原始 HANDLE（增量 1）。管道名与令牌经环境变量 `WEAVESPACE_TERMINAL_CHANNEL` 下发给子进程（**下一增量**在原生模块环境白名单加入该键并在 owner/worker 启动时注入，本增量未改白名单）。

## 2. 新增

- `packages/terminal-channel/index.ts`（**新包**，唯一公开入口）：
  - `openChannelServer({path, token})` → `{accept(timeoutMs), close()}`；
  - `connectChannel({path, token})` → `TerminalChannel{send, onMessage, onFault, close}`；
  - `TERMINAL_CHANNEL_MAX_FRAME = 262144`。
- 契约 `tests/spikes/terminal/contracts/terminal-channel.test.mjs`（8 例，H02-C01…C08）。
- CI：`terminal-03c-b1-native-owner.yml` 增加一步跑通道契约（h07 / h08 收口分支）。

**为何放 `packages/` 而不是 `plugins/`**：架构测试 CT-11e 禁止插件源码直接 import `net`（网络能力归 Host/包）；第一版放在 `plugins/terminal/host/terminal-channel.ts` 时 P0 的 CT-11e 变红（3530 pass / 1 fail），移到独立包后复绿。属任务书范围内的新增文件（传输层），已在此记录。

## 3. 先红后绿

- 红：模块不存在，`ERR_MODULE_NOT_FOUND`。
- 绿：8/8 PASS；其中有 `SystemRoot` 一类的真实命名管道连接/收发/超时/拆帧/满帧 256 KiB。

## 4. 变异探针

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| A | `tokenMatches` 恒为 true | C02 失败（其余 7 例仍过） | 令牌握手 |
| B | 读帧去掉 256 KiB 上限 | C03 失败（其余 7 例仍过） | 帧上限 |

探针 A 首次运行时 C02 因失败路径未关闭服务端通道而挂住；已在测试里给 `accepted` 加清理句柄（`accepted.then(end=>end.close(), ()=>{})`，断言未改），重跑探针 A 正常快速失败。两探针已还原，最终 8/8 复绿。

## 5. 本地门禁（提交前，Node v22.23.4，本机 Windows 11 x64 build 26200）

| 门禁 | 结果 |
|---|---|
| 通道契约 | 8 pass / 0 fail |
| `npm run test:p0` | 3534 tests：3531 pass / 0 fail / 2 skipped / 1 todo，exit 0 |
| `npm run typecheck` | 通过（含 `Buffer<ArrayBufferLike>` 显式标注） |
| `npm run typecheck:apps` | 通过 |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

## 6. 本增量边界与下一步（增量 2b）

- 尚未把通道接进 `windows-owner.ts` / `windows-owner-process.ts` / `windows-pty-worker.ts`；旧的 `fork` IPC 仍在用。
- 增量 2b：原生模块环境白名单加入 `WEAVESPACE_TERMINAL_CHANNEL`；Host 侧用 `openChannelServer` 起通道并在 `launch` 后 `accept`；owner 进程用 `connectChannel` 代替 `process.on('message')`；随后同样替换 owner→worker；最后删两处 `assign(pid)`。
