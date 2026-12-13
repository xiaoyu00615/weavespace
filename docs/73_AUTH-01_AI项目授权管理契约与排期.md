# AUTH-01 · AI 项目授权管理契约与排期

基线 3a33835bd86846bf270911adaf558cc744b50aa3。目标：普通 AI Chat 插件提供项目授权管理，无须反复退出程序和终端重启。此阶段只冻结纯计划契约，不注册 HTTP 路由，不改变启动名单、凭据或当前授权。DSH 关闭。

## 既有事实
- CLI initializeDevAi 选择显式项目编号；从受信 OS 目录选择器记录及精确根身份构建名单。createBootstrapStore 以 Windows Credential Manager 收据绑定 Store 及不可变配置；save 在 workspace.lock 存在时拒绝。
- readAiStartup 在托管 Store 锁取得后组合 AI 扩展；createAiHostExtension 的 roots Map 绑定启动项目和 rootToken。每次访问继续验证 runtime.assertUsable、根身份及 PermissionService。
- Provider 严格/个人批准模式仅处理模型设置，不等于 AI 项目授权。普通 AI 不自动读项目原始文件，项目内会话仍属于项目。

## 分层
1. contracts/ai-project-authorization.ts：有限单项目 grant/revoke 请求、非敏感显示行、版本及结果。禁止全选、路径、rootToken、renderer approval 字段。revision 后续由 Host 产生不可预测版本令牌，不是授权凭证。
2. Host ai-project-authorization-plan.ts：只接受可信运行时可用项目/根身份和当前已批准名单；单项新增/撤销、CAS 冲突、上限、禁止根身份自动替换。纯计划 ready 不授予权限。
3. AUTH-02：AI 插件设置页新增授权管理子页；主程序不内置业务 UI。先只读查询可用/不可用/授权状态；不展示绝对路径、rootToken、凭据或原始批准收据。没有 Host 能力时明确显示不可用，不伪造可编辑。
4. AUTH-03：独立 Host 授权服务与持久化适配。只有标记 development 的可信启动链可启用；release 与 legacy 保留原路径。禁止绕过 CLI save 的 workspace.lock 检查。新写入端必须证明当前 Host 持有可信 Store 锁、Store 根身份及唯一写入者；以不可变配置+凭据收据读回确认作为持久化提交点，兼容已有启动读路径。收据冲突/未知时关门，不用内存名单冒充成功，不覆盖用户数据。禁止复用 renderer 信任模式作为授权批准。使用独立系统确认窗口，展示待授权项目和真实本机根路径（只在可信窗口），拒绝/超时/关窗不提交。批准后重新核对 revision、项目根身份、权限、Host lock、请求授权与在途状态。新增不能自动扩大模型/文件/Agent 权限；撤销只撤 AI 授权，不删除项目/会话/凭据。撤销期间阻止新请求，若已有在途操作则拒绝并提示结束后重试，后续再审计是否支持有界取消。跨重启及提交失败安全性必须专项证明。
5. AUTH-04：原 CLI 和原权限负对照、未授权调用、过期 revision、根替换、取消/超时、Host 关闭/锁失效、收据异常、会话保持、重启恢复、真实 Chrome UI、真实 Windows 用户批准分别验收。未验证不开放生产写入。

本阶段提交只包含纯计划、契约、测试和 CI，不连接真实授权。计划与既有项目授权及普通 Chat 权限是不同层次。后续若无法证明可信持锁写入与运行期撤销安全，不提供无重启授权，保留 CLI。正式发布 HOLD，V0.1.4 不移动。
