import type {DocumentToolHelp} from '../../../packages/contracts/document-tools.ts';
export const jsonHelp:readonly DocumentToolHelp[]=[
 {id:'format',title:'格式化 JSON',body:'对整个有效 JSON 使用两个空格缩进。仅修改标记之间的空白，保留大整数、科学计数法、重复键、键顺序和字符串转义。不会自动保存。语法错误或超过处理限制时不执行。',example:'{\n  "name": "WeaveSpace",\n  "enabled": true\n}',insertCommand:'format'},
 {id:'compact',title:'压缩 JSON',body:'移除标记之间不必要的空白，保留字符串内部空白、原始数字和键值。保留 BOM 及末尾换行（如存在）。可以撤销。',example:'{"name":"WeaveSpace","enabled":true}',insertCommand:'compact'},
 {id:'syntax',title:'检查语法与错误位置',body:'切换至预览模式查看当前未保存内容的语法检查结果。无效 JSON 显示首个错误的行号、列号及原因；返回源码自行修正。行列按 UTF-16 计算。语法检查不等于业务配置校验。',example:'{"name": } → 第 1 行，第 10 列：需要 JSON 值'},
 {id:'rules',title:'JSON 使用规则',body:'对象键和字符串使用双引号。对象与数组的成员使用逗号分隔；不能保留尾随逗号，不支持注释或 JSON5。重复键会原样保留，使用方可能有不同解释。最多支持 64 层嵌套、1 Mi UTF-16 单元输入和输出。',example:'{"items":[1,true,null],"note":"text"}'},
];
