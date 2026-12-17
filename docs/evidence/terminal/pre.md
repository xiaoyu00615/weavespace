# TERMINAL-PRE — 独立手动终端插件技术预研与准入设计

基线 main a1aa70bf427e405a1bf9c6ebc4d79000855ca5af（PR #65，文档 merge，与获准候选 18dc49ce65b192124a39ec47ce62e89794aa4cac 内容一致）。生产基线 951c67041547051109283b2d8c8e197ec0cae1d3 的主线 9/9 workflows、22/22 Jobs PASS。09 文档已合并；合并后新 main 8 套 CI 尚未全完成时开始只读研究。PRE 是源码/公开资料设计冻结候选，不是 PTY 可用性证明。下一步先确认 main 全绿，再实测依赖和进程所有权；禁止提前开放执行 API。V0.1.5-rc.1 不改版本，发布 HOLD，DSH 关闭、V0.2 暂停。

## 1. 用户需求与最小产品范围
底部 Dock 增加独立终端插件，可启停、分类/显示，手动启动 Windows PowerShell 5.1 或 CMD；PS7 仅验证存在才列出。真实交互 stdin/VT output/resize/Ctrl+C/exit，支持多个 session 和长时运行开发服务。新建时选已授权本地项目，默认使用当前项目（多项目不明确时选择）；已有 session 不随导航/项目切换改变 cwd。灰白 UI、可见快捷键和小尺寸可用；新建/选择/结束、折叠与恢复为首版；分屏/最大化仅在已有通用布局可复用或实际验收需要时增量，不为终端写死 Core。Git Bash/WSL/Linux/macOS 预留平台适配，不宣称首版支持。不是 exec 单命令、AI 执行工具或远端终端。Demo/Legacy/不受信配置禁执行。

## 2. 已有能力查重（固定基线）
| 责任 | 源码事实 | 决定 |
|---|---|---|
| Dock | apps/shell/src/components/dock/BottomDock.tsx 191行；通用 tab/折叠/高度/选择，隐藏或折叠时不渲染业务；BottomPanelInput 仅 visiblePaneCount | REUSE；业务会话由插件 controller 持有，不绑 view mount，不扩容 |
| 注册/投放 | packages/contracts/project-workbench-regions.ts, page-regions.ts：bottom cap4，WORKBENCH_BOTTOM_PLACEMENTS；Registry collectWorkbenchRegionFacts；plugins/dock-status/client.tsx 14行只读 | EXTEND 一项稳定 owner/id 与静态目录声明，复用 catalog、runtime，检查 preference allowlist/默认激活，不复制 Dock |
| 停用 | packages/plugin-runtime/plugin-runtime.ts canDeactivate 同步 owner guard、hasDirtyState；Registry setEnabled | REUSE；Host 权威 session/正在创建/关闭状态同步到 guard，未知 fail closed；停用不可绕过 host admission，必要新增窄 stop 协议，禁止 force 直接杀用户工作 |
| 通信 | server.ts 147–168 LocalHostExtension 单一 handlePost；1073 创建；2842–2889 /api/extensions/ POST token+Origin、clientKey=token hash、AbortSignal、NDJSON stream，frame≤512KiB、writableLength≤256KiB | EXTEND 现有 Host 扩展 composition，AI 路径原封不动；严格 namespace dispatch，不能把 AI 扩展覆写；优先原 authenticated NDJSON + bounded POST，无新公网服务器 |
| 生命周期缺口 | server.ts close() disposed=true、closeAllConnections、diagnostics/store cleanup；无 extension dispose；listen failure 清 Store | EXTEND generic optional close/dispose once，启动失败/正常退出/worker crash/超时均覆盖，close admission before cleanup，保留 store lock 释放；禁止巨型 server.ts 添加终端业务 |
| 启动 | apps/server/src/main.ts 75行仅 managed 时 readAiStartup，依赖 WS_AI_HOST_CONFIG；SIGINT/SIGTERM 走 server.close | EXTEND 明确单独本机 Terminal opt-in，不依赖 AI key/模式、普通 dev 可用；扩展 factories 独立降级，不能导致基本 Host 启动失败 |
| 本机审批 | ai-terminal-approval.ts 27行是 AI personal mode 父 launcher stdin IPC，不是 PTY；native approval 另有入口 | REUSE 信任边界和有界 challenge 模式，不继承 AI grant，不让 renderer 自称 userApproved |
| 项目授权 | project-runtime.ts assertUsable(projectId)、rootToken/providerId、withDiskOp、root reinspection；permission-service.ts 仅 read/write | REUSE root identity/access admission；新增单独执行同意，不把 write grant 当 execute grant；不长期占 withDiskOp 锁，不绕过 revoke |
| 构建 | root package.json / shell package.json / server package.json：Node CLI ESM、React19.3.1、Vite8.3.8；现 CI Node22.23.5，Windows 原生 build 已有 | EXTEND 现有依赖锁定/构建/版本准备；原生缺失仅终端不可用，npm ci --ignore-scripts 路径必须明确处理 |
| UI 持久化 | 当前全局 Dock 展示偏好、V1 project identity；08/09 已验收 | REUSE；不写终端命令/输出/进程到工作区 snapshot，不自动恢复执行 |

## 3. 技术选择与上游风险（2026-12-17 查阅）
- 首选 @xterm/xterm + @xterm/addon-fit（官方 https://xtermjs.org/docs/guides/using-addons/ ）。终端模拟器必须支持字节/VT、IME、复制选择和 resize；不要用 textarea、innerHTML、命令解析器重造。https://xtermjs.org/docs/guides/flowcontrol/ ：write callback 与消费速度可用于背压。稳定配对版本/lock integrity/许可与依赖审计在 spike 冻结；未安装或编译，不能声称版本已兼容。
- Microsoft node-pty 公开 npm latest=1.1.0（https://www.npmjs.com/package/node-pty?activeTab=versions）；支持 ConPTY 的 Windows 10 1809+、Linux/macOS；实际 Windows build/架构/Node ABI/N-API/prebuild 与 PowerShell 5.1 install、MSVC 需求必须通过精确 tarball+真实 CI 验证。上游源码 https://github.com/microsoft/node-pty ，不能从 main 推断 stable tarball。Mac spawn-helper 包权限报告 #919，Windows node-pty 1.1.0/Node22 写入退出竞态报告 #976（https://github.com/microsoft/node-pty/issues/976，2026-09-21，查询时 open）；不是本仓库已复现缺陷。选择独立 child process PTY worker 而非主 Host 直接 require；worker_threads 不是足够的 native crash 隔离。实测失败时先核验受维护修复版本/受控补丁；必要才评估最小 native ConPTY helper，不直接转成 exec/pipes 假终端、不随意使用未知 fork。
- https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session 与 https://learn.microsoft.com/en-us/windows/console/closepseudoconsole ：ConPTY pipe 双向独立消费，旧 Windows close 可能阻塞，不能在读线程上堵死关闭。https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects ：Job Object KILL_ON_JOB_CLOSE 适用于实际关联进程；子进程/嵌套 job/外部服务创建存在边界。验证 worker/PTY child 在执行用户代码前进入 owned job（必要受控 native helper），禁止 breakaway，非继承 job handle，Host/独立监督者掌握句柄；异常退出/Host crash 的 owned tree 清理须实测。不能只靠 PTY.kill、PID 字符串、taskkill /IM；不能以 job object 冒充权限沙箱。正常关闭、强制终止、worker crash、句柄泄漏、外部服务启动进程均区分证据。
- https://xtermjs.org/docs/guides/security/ ：同 HTML scripting context 可读取输入/操纵终端。现 x-ws-token 是客户端会话凭据，不是插件身份；同源 JS 不能证明真人或排除被攻陷脚本。现可信 bundled-only 插件模型，不承诺恶意同进程插件隔离。安全 spike 需验证终端独立受信 scripting context/专用短期会话能力（优先隔离 origin 的本地终端视图，严禁开放通用 postMessage write bridge；若无法证明边界则 HOLD，不退回裸同源 exec API）。独立 context 如需本机端点仅 loopback、精确 origin、原 Host 策略复用或最小可信代理，不能新开无鉴权端口。开发与发布模式均禁止远端动态 JS/CDN、terminal output 当 HTML、OSC52 自动剪贴板、自动链接打开或自动执行建议；CSP/资源策略实测。终端能力不注册到 AI/DSH/工具调用，不向 AI 发送 stdout/input。不能承诺具有本地 OS 权限的恶意程序/浏览器扩展完全被隔离。
- VS Code https://code.visualstudio.com/docs/terminal/advanced 的重连与进程 revive 区分可参考：V0.1 仅同一 Host 生命周期内重新接入授权会话，重启不自动重建/重放命令。保留原进程不等于保留完整屏幕；xterm model/controller 可在 UI 折叠时保留有界内存，断流/重新挂载用序号+有界缓冲或验证过的 VT checkpoint，缺口明确提示，不声称任意字节尾部能精确还原光标/模式。避免持久化 serialize 状态。

## 4. 推荐边界与数据流（待 spike 冻结）
Dock(现有) -> terminal plugin client/controller -> terminal-only authenticated capability -> Host LocalHostExtension namespace terminal -> session manager -> 独立 PTY worker process -> OS ConPTY / shell。Core 只负责通用扩展组合与 shutdown hook。建议 plugins/terminal/{manifest.json,client.tsx,panels/,state/,styles/,host/} 与 packages/contracts/terminal.ts；具体 worker/native 放置按实际 build resolver 选定，避免复制主程序。UI 不直接接触 child_process，Host 不接收任意 executable/cwd/env/PID、用户伪造 owner/approve 字段。
- 公开候选操作 status/profiles/create/list/attach/write/resize/interrupt/close；create 仅 profileId/projectId/opaque trusted challenge + client operation id，Host 解析已授权根目录/本机 shell profile，核验 actor/client/session generation/root identity；初版不接收任意相对 cwd，后续文件夹入口经现有安全路径解析。对同一 owner 的多个会话不混流；attach owner scope，token rotation 不自动转移，拒绝跨 tab 未授权接入；reload 同 client 的恢复条件需证据。命令是已授权 shell 的交互字节，不当作一次 HTTP cmd 执行。重复 create 不重复启动，断流只重连读，不重放 write/interrupt/close。可变状态 actor/session/generation 在每个操作检查，退出后拒绝输入/resize，权限撤销或 root 失效立即关闭对应 owned session，不能保证已执行命令的副作用可撤回。
- 首次创建须本机可信批准（用户明确知道 shell 使用当前 OS 账号权限、cwd 不是沙箱，命令可能访问授权项目以外文件和网络；本应用不提供远端终端/自动提权）。最初每个 session 一次性审批绑定 profile/project/root/client/nonce/expiry，拒绝回放/错误 origin/AI grant。Host 停止/断开受控 close。权限撤销时由 Host 触发、不能依赖 UI。已有 read/write 仅用于准入起始路径，不能约束 shell 后续命令。若要限制 OS 文件访问/网络需独立隔离方案，未授权扩展本任务。
- child env 从最小明确允许列表构造（SystemRoot/PATH/ComSpec/USERPROFILE/TEMP 等实际需求），剔除 WS_AI_HOST_CONFIG、token、NODE_OPTIONS、内部凭据及父 IPC，可信系统绝对路径、明确 argv、不使用 shell:true / cmd 拼接，不自动加载脚本/安装软件/改执行策略。PS profile 默认 no-profile，CMD /D；后续用户设置另审。不是凭据隔离：OS 用户仍可主动访问自己的文件/凭据；不能假称删除 env 就是沙箱。
- 资源初始建议（非用户最终规格）：全 Host ≤8 session，单会话输出内存 ≤2MiB、frame ≤32KiB、输入 batch ≤16KiB，cols/rows 正整数合理上限；有限 queue、单写者 generation、rate/背压、关闭超时和可观察 overflow/gap；压测后调整。日志仅 session count、脱敏状态、错误码、耗时；无 cwd/命令/输出/凭据/任意 JS 透传，设置只保存 profile/展示偏好。Ctrl+C 转终端输入而非全局应用退出；明确结束才终止该会话；Dock 折叠/切页不杀会话，owner 停用若 session/approval/close pending 则拒绝，正常 Host stop 先禁止新任务、清理 owned processes 再释放资源；worker crash 标记失效，禁止自动复活。外部编辑/删除绕过回收区，必须明确提示，测试既有 refresh/conflict/dirty guard，不承诺强制拦截或自动回收。

## 5. 按实际依赖的排期（先不增加业务代码）
| ID | 工作包 / 退出证据 |
|---|---|
| PRE | 本文查重、公开资料及风险记录；依赖/安全/进程可行性尚未实测 |
| 01-SPIKE | 固定 Node22.23.5/Windows x64 测试 runner，核验稳定 tarball/许可/锁/Windows PowerShell 5.1 install/npm ci --ignore-scripts/发布准备；真实 CMD+PS 输入输出、Unicode/中文、resize、Ctrl+C、退出并发 #976、正常/强杀/Host crash owned tree、孤立进程负对照；独立 scripting context/一次性可信审批 PoC，失败 HOLD；不接入产品 |
| 02 | 冻结 contracts、独立终端 manifest/静态投放/默认关闭，复用 permission/session token + 单独可信执行批准，扩展组合和可关闭生命周期；旧 AI 无回归 |
| 03 | Host 独立 terminal adapter/session/worker，bounded streaming、真实 PTY 多会话及生命周期、root revoke/owner isolation/attach 重连、无命令重放，真实 Windows 原始正负对照 |
| 04 | xterm UI、fit、灰白、会话列表/选择、新建/关闭/中断、折叠/恢复、可用快捷键；不改 Core Dock 业务分支；安全 context 和 no hidden IO |
| 05 | 项目绑定与设置、启停 guard、重载/关闭/外部修改冲突，必要才增加通用 toolbar 入口或布局功能；不复制原配置系统 |
| 06 / FINAL | 真 Host/Chrome/Windows 测试、极限与故障注入、旧 P0/AI/doc/目录/launcher/release build gate；独立审计、文档、批准合并/main CI、用户自启本机验收；不提前发布 |

01 后按实际可行性合并/拆分后续工作包，不为排期重造模块。先检查测试与生产消费者；每项 PRE/RED/GREEN/VERIFY 按实际需要，保留首次失败与负对照，不增加无关 Skip/TODO。每轮完整排期；禁止主线并发覆盖/未经批准合并。终端完成后 V0.1 实际使用修复及基线冻结；V0.2 AI 协作暂停，AI 命令执行不属于本任务。


## 2026-12-17 actual progress

- TERMINAL-01A PASS: Windows run 49972140135 / job 154032739037 / artifact 17077799843; CMD, Windows PowerShell 5.1, Unicode, resize, Ctrl+C, 12 independent lifecycle cycles, Job Object tree and unrelated-process negative control all pass. Details: [01A evidence](01a-spike.md).
- TERMINAL-01B in progress: test Node Host ownership with @seydx/win-job 0.1.0 N-API package, abrupt Host/worker death, process cleanup, and standard npm ci under Windows PowerShell 5.1. This is a new candidate only, not an approved production dependency. Details: [01B evidence](01b-spike.md).


## 2026-12-17 TERMINAL-01B final and 01C security gate

- 01B PASS: Node 22 N-API Job Object owner, Host hard-crash, worker crash, descendant/ConPTY cleanup and unrelated canary; standard npm ci from Windows PowerShell 5.1 also passed. Run 49973636859 / job 154037668682 / artifact 17079717805. See [01B final evidence](01b-spike.md).
- 01C in progress: real Host Origin/CSRF boundary and trusted parent-launcher IPC approval tests. Current same-origin renderer is trusted bundled code, not sandboxed; token is not plugin identity. See [01C security design](01c-security.md).
