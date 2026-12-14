import type {DocumentToolHelp} from '../../../packages/contracts/document-tools.ts';
export const plaintextHelp:readonly DocumentToolHelp[]=[
 {id:'uppercase',title:'英文转大写',body:'选中需要修改的文字，执行转大写。仅转换 ASCII 英文字母，不改动中文、重音字符、数字、换行或其他内容。没有选区时不执行。',example:'abc → ABC',insertCommand:'uppercase'},
 {id:'lowercase',title:'英文转小写',body:'选中文字后执行转小写。仅转换 ASCII 英文字母，保留其他字符与原有换行。',example:'ABC → abc',insertCommand:'lowercase'},
 {id:'indent',title:'增加缩进',body:'当前行或选区覆盖的每行前插入两个空格，包括空行。若选区恰好结束在下一行开头，不处理下一行。',example:'text →   text',insertCommand:'indent'},
 {id:'unindent',title:'减少缩进',body:'当前行或选区覆盖的每行最多移除开头两个空格，或一个制表符。不修改其他位置的空白。',example:'  text → text',insertCommand:'unindent'},
 {id:'trim-trailing',title:'清理行尾空白',body:'仅清理当前行或所选行末尾的空格和制表符，保留换行、行首缩进及其他文字。可以撤销；不会自动保存。',example:'text  → text',insertCommand:'trim-trailing'},
];
