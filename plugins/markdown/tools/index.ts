import type {DocumentToolsCapability} from '../../../packages/contracts/document-tools.ts';
import type {DocumentEditCommandCapability} from '../../../packages/contracts/document-edit-command.ts';
import {bold,italic} from './inline.ts';
import {markdownHelp} from './help.ts';
import {heading,paragraph,quote,unordered,ordered} from './block.ts';
import {inlineCode,link} from './insert-inline.ts';
import {codeBlock,divider} from './insert-block.ts';
import {insertImageReference} from './insert-image.ts';
import {strike} from './strike.ts';
import {taskList,taskCheck} from './tasks.ts';
import {insertTable,appendTableRow,appendTableColumn} from './table.ts';
import {deleteTableRow,deleteTableColumn,formatTable} from './table-maintenance.ts';
const tableCommands=[{id:'insert-table',label:'插入表格',icon:'table'},{id:'table-add-row',label:'追加行',icon:'table-row'},{id:'table-add-column',label:'追加列',icon:'table-column'},{id:'table-delete-row',label:'删除所选行',icon:'minus'},{id:'table-delete-column',label:'删除空列',icon:'minus'},{id:'table-format',label:'整理表格',icon:'table'}].map(c=>({...c,kind:'edit' as const,modes:['editor'] as const}));
const advancedCommands=[{id:'strike',label:'删除线',icon:'strikethrough'},{id:'task-list',label:'任务列表',icon:'list-checks'},{id:'task-check',label:'切换完成状态',icon:'check-square'}].map(c=>({...c,kind:'edit' as const,modes:['editor'] as const}));
const insertCommands=[{id:'inline-code',label:'行内代码',icon:'code'},{id:'link',label:'链接',icon:'link'},{id:'code-block',label:'代码块',icon:'code-block'},{id:'divider',label:'分隔线',icon:'minus'},{id:'insert-image',label:'图片引用',icon:'image'}].map(c=>({...c,kind:'edit' as const,modes:['editor'] as const}));
const headings=Array.from({length:6},(_,i)=>({id:'heading-'+(i+1),label:(i+1)+'级标题',kind:'edit' as const,modes:['editor'] as const,icon:'heading-'+(i+1)}));
const blockCommands=[...headings,...[{id:'paragraph',label:'普通段落',icon:'paragraph'},{id:'quote',label:'引用',icon:'quote'},{id:'unordered',label:'无序列表',icon:'list'},{id:'ordered',label:'有序列表',icon:'list-ordered'}].map(c=>({...c,kind:'edit' as const,modes:['editor'] as const}))];
export const markdownTools:DocumentToolsCapability={
 apiVersion:1,extensions:['.md','.markdown'],help:markdownHelp,
 commands:[
  {id:'bold',label:'加粗',kind:'edit',modes:['editor'],icon:'bold',shortcut:'Ctrl+B'},
  {id:'italic',label:'斜体',kind:'edit',modes:['editor'],icon:'italic',shortcut:'Ctrl+I'},
  ...blockCommands,...insertCommands,...advancedCommands,...tableCommands
 ],
 menus:[{id:'format',label:'格式',order:10,groups:[['bold','italic'],['strike']]},{id:'paragraph',label:'段落',order:20,groups:[['paragraph',...headings.map(h=>h.id)],['quote','unordered','ordered'],['task-list','task-check']]},{id:'insert',label:'插入',order:30,groups:[['inline-code','link'],['code-block','divider'],['insert-table','insert-image']]},{id:'table',label:'表格',order:40,groups:[['insert-table'],['table-add-row','table-add-column'],['table-delete-row','table-delete-column','table-format']]}],
 toolbars:[{id:'inline',label:'文字格式',order:10,placement:'top',commands:['bold','italic']},{id:'headings',label:'标题',order:20,placement:'top',commands:['heading-1','heading-2','heading-3']},{id:'blocks',label:'段落格式',order:30,placement:'top',commands:['quote','unordered','ordered']},{id:'insert-inline',label:'行内插入',order:40,placement:'top',commands:['inline-code','link','insert-image']},{id:'insert-block',label:'块级插入',order:50,placement:'top',commands:['code-block','divider']},{id:'advanced',label:'高级格式',order:60,placement:'top',commands:['strike','task-list','task-check']},{id:'table',label:'表格',order:70,placement:'top',commands:['insert-table','table-add-row','table-add-column']}]
};
export const markdownEditCommands:DocumentEditCommandCapability={apiVersion:1,handlers:{bold,italic,...Object.fromEntries(headings.map((h,i)=>[h.id,heading(i+1)])),paragraph,quote,unordered,ordered,'inline-code':inlineCode,link,'code-block':codeBlock,divider,'insert-image':insertImageReference,strike,'task-list':taskList,'task-check':taskCheck,'insert-table':insertTable,'table-add-row':appendTableRow,'table-add-column':appendTableColumn,'table-delete-row':deleteTableRow,'table-delete-column':deleteTableColumn,'table-format':formatTable}};
