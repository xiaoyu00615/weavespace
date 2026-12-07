# 纸白 · 雾蓝

为长时间阅读和编辑做的浅色工作台主题。底色以纸白和中性浅灰分层，
低饱和蓝只用在选中状态、键盘焦点和活动窗格边缘。不是新的默认主题，
也没有改变布局、字体或保存逻辑。

## 改哪里

| 要改什么 | 文件 |
| --- | --- |
| 基础色值 | `palette/colors.css` |
| 左栏、工具条、分隔线 | `workbench/surfaces.css` |
| 编辑区、文档预览、空窗格 | `documents/reading.css` |
| 选中、悬停、焦点、未保存提醒 | `interaction/states.css` |
| WeaveSpace 的变量名或版本兼容 | `adapter/weavespace.css` |
| 单独演示页 | `preview/` |
| 变量解析、作用域和对比度检查 | `tests/` |

解压后打开 `preview/index.html`，可在「原灰白」与「纸白 · 雾蓝」之间切换；
点击窗格或用 Tab 可看焦点。此页是独立样例，不接 Host、不读写文件，
与正式工作台交互不完全等同。

**当前宿主还没有主题插件加载器。** 这一目录是可复用主题包，
`manifest.json` 描述自己的包约定，并不是现有插件管理器能直接识别的清单。
没有修改注册表、App 或任何宿主样式；不会自动出现在「插件」页，也不会自动生效。
未来经明确授权接入时，仅由主题加载器载入 `theme.css`，在根元素设置
`data-ws-theme="paper-slate"`；移除属性和样式表即可还原。请勿把变量继承当作隔离执行第三方代码的机制。

参考：[VS Code Theme Color](https://code.visualstudio.com/api/references/theme-color) 按编辑器/侧栏/活动状态分色；
[IBM Carbon 浅色分层](https://www.carbondesignsystem.com/building-blocks/foundations/color/overview) 用浅色层次区分区域；
文本和焦点选色分别参照 [W3C 文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum)
与 [非文本对比度](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast)。
