# Markdown 公共解析模块

唯一公共入口 `index.ts`；`blocks.ts` 为内部纯解析实现。供 Markdown 文件查看器及 AI 对话独立复用，不依赖插件、React、Host、文件系统或网络。公开 API：`parseMarkdown`、`parseInline`、`classifyBlock`、`safeHref` 和 AST 类型 `Block`、`Inline`。链接白名单及解析终止规则保持原实现；AI 对话插件额外限制其自身可点击链接。旧 Markdown 插件的 `blocks.ts` 仅作兼容转发，不复制解析器。

专项：`node --experimental-strip-types --test tests/suites/11-architecture.test.ts tests/suites/19-s9a-markdown.test.ts`。
