# UI-F04-01-A11Y-01-RED · 命令面板键盘选中项无障碍契约

- 任务：UI-F04-01-A11Y-01-RED（仅 RED，不修改生产代码）
- 分支：`wip/ui-f04-01-a11y-red`
- 父提交：`594d704731048f39209d4da6e99ed23fca6234c6`
- 冻结 main：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`
- 新增测试：`tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs`

## 1. 为什么采用 Combobox + Listbox 模式

仓库中未发现既有的无障碍交互规范（全仓仅 `docs/evidence/ui-f03-b4-r4-01-dr01` 的
"无障碍"是存储迁移语境，与 ARIA 无关）。因此本轮按任务书建议采用**唯一一套**
Combobox + Listbox 模式，未混用其它模式：

| 角色 | 元素 | 契约 |
|---|---|---|
| `combobox` | 搜索框 | `aria-expanded=true`（打开时）、`aria-controls` 指向 listbox |
| `listbox` | 命令列表 `<ul>` | id 与 `aria-controls` 一致、可访问名「可用命令」 |
| `option` | 每个命令项 | 活动项 `aria-selected=true` |
| `aria-activedescendant` | 搜索框 | 指向当前活动 option 的真实 id |
| disabled | 禁用命令 | AX `disabled=true`，方向键跳过 |
| 空结果 | `没有匹配的命令` | `role=status/alert` 或 `aria-live` 公告 |

## 2. 测试形态（真实浏览器 + 真实 AX Tree）

- 连接真实 Chrome（CDP），调用 `Accessibility.getFullAXTree`，**不做源码字符串匹配**。
- 键盘用 `Input.dispatchKeyEvent`（真实按键路径）；脚本记录 `input-mode`。
- 每次断言前保存 AX 快照到 `ax/`，末尾截图到 `screenshots/`。
- 不进入 `tests/suites`：P0 运行器在单进程内装载套件、不允许启动/连接浏览器；
  本套件是显式运行的浏览器套件，不改变 P0 门禁范围。
- 运行：`node tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs`
  （环境变量 `WS_A11Y_APP_URL` / `WS_A11Y_CDP_PORT` / `WS_A11Y_EVIDENCE`）。

## 3. 断言清单（10 项）

| ID | 断言 | 首次 RED 实际 |
|---|---|---|
| A01 | 搜索框 `role=combobox` 且 `aria-expanded=true` | `null !== 'combobox'` |
| A02 | `aria-controls` 指向 `role=listbox`，AX 有 controls 关系 | `null !== 'listbox'` |
| A03 | 初始活动项由 `aria-activedescendant` + AX `selected=true` 表达 | activedescendant 为 `null` |
| A04 | ArrowDown 后活动项与 activedescendant 同步 | 键盘已把 `data-selected` 移到 `navigate.plugins`，ARIA 仍为 `null` |
| A05 | ArrowUp 从首项回绕到末个可用项 | ARIA 为 `null`，AX 无 selected |
| A06 | 禁用项在 AX 中 `disabled=true` 且方向键跳过 | AX 中命令是 `button` 而非 `option` |
| A07 | 过滤「插件」后活动项为唯一匹配 | activedescendant 为 `null` |
| A08 | 无匹配结果可被辅助技术公告，且移除活动项 | listbox 角色缺失；空态 `<li>` 无 status/live |
| A09 | Enter 执行的命令 = AX 识别为 selected 的命令 | AX 中不存在任何 selected option |
| A10 | 关闭重开后活动项指向存在的项 | 重开后 activedescendant 为 `null` |

**首次 RED：0/10 通过，10 项失败**（`first-red.log` 为首次运行输出，未被覆盖；
后续复跑写入 `rerun-*.log`）。提交前仅去除行尾空格（1965→1937 字节）以通过
`git diff --check`，断言文本、失败原因与顺序未改。

## 4. AX Tree 实证（`ax/A03-initial-active.json`）

角色分布：`dialog`×1、`textbox`×1、`list`×1、`listitem`×7、`button`×8，**无**
`combobox` / `listbox` / `option`。命令项是 `button`，禁用项虽在 AX 中 `disabled=true`
（`打开项目 已在当前页面`），但没有 `option` 语义与 `selected` 状态。
搜索框只有 `controls: "_r_6_"`，没有 `expanded` / `activedescendant`。

## 5. 回归

- Suite 155（`155-ui-f04-command-palette.test.ts`）：**7/7 PASS，exit 0**，未修改。
- 生产代码、CSS、状态结构、命令白名单、Host/Core/Storage：**0 改动**。

## 6. 仍未覆盖 / 已知边界

1. 本套件验证的是 **ARIA/AX 契约**，不重复验证 B01–B07 的交互行为（已由前轮覆盖）。
2. 未覆盖屏幕阅读器（NVDA/JAWS）端到端朗读；只到 AX Tree 层。
3. 未覆盖 `aria-autocomplete`、`aria-owns` 等可选属性（契约未要求）。
4. 未覆盖触摸/移动端与窄视口下的可访问性（前轮已有可用性证据）。
5. 未覆盖命令项分组（`group`）与多 listbox 场景；当前产品只有单一命令列表。
6. 测试依赖外部已启动的 Host/Shell/Chrome；不进入 P0，需在验收环境显式运行。
