import type {DocumentToolHelp} from '../../../packages/contracts/document-tools.ts';
/** Localized offline help, separate from presentation and edit handlers. */
export const markdownHelp:readonly DocumentToolHelp[]=[
 {id:'heading',title:'标题（#）',body:'行首输入 1 到 6 个井号，再加空格与标题文字。井号越多，标题层级越低。工具栏可选择对应级别。',example:'# 一级标题\n## 二级标题\n### 三级标题',insertCommand:'heading-1'},
 {id:'quote',title:'引用（>）',body:'在行首使用大于号和空格，表示引用内容。可以选择多行后使用引用工具。',example:'> 这是一段引用',insertCommand:'quote'},
 {id:'list',title:'列表（- / 1.）',body:'无序列表使用减号或星号加空格；有序列表使用数字、英文句点及空格。当前工具适用于平铺列表。',example:'- 第一项\n- 第二项\n\n1. 第一步\n2. 第二步',insertCommand:'unordered'},
 {id:'bold',title:'加粗（**）',body:'使用两个星号包围需要强调的文字。选中文字后可点击加粗，或使用 Ctrl+B（macOS：Command+B）。',example:'**重点文字**',insertCommand:'bold'},
 {id:'link',title:'链接',body:'方括号内填写显示文字，圆括号内填写链接地址。插入链接工具会选中待修改的地址。',example:'[参考资料](https://example.com)',insertCommand:'link'},
];
