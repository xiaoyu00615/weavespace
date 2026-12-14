import type {DocumentToolsCapability} from '../../../packages/contracts/document-tools.ts';
import type {DocumentEditCommandCapability} from '../../../packages/contracts/document-edit-command.ts';
import {bold,italic} from './inline.ts';
import {heading,paragraph,quote,unordered,ordered} from './block.ts';
const headings=Array.from({length:6},(_,i)=>({id:'heading-'+(i+1),label:(i+1)+'级标题',kind:'edit' as const,modes:['editor'] as const,icon:'heading-'+(i+1)}));
const blockCommands=[...headings,...[{id:'paragraph',label:'普通段落',icon:'paragraph'},{id:'quote',label:'引用',icon:'quote'},{id:'unordered',label:'无序列表',icon:'list'},{id:'ordered',label:'有序列表',icon:'list-ordered'}].map(c=>({...c,kind:'edit' as const,modes:['editor'] as const}))];
export const markdownTools:DocumentToolsCapability={
 apiVersion:1,extensions:['.md','.markdown'],
 commands:[
  {id:'bold',label:'加粗',kind:'edit',modes:['editor'],icon:'bold',shortcut:'Ctrl+B'},
  {id:'italic',label:'斜体',kind:'edit',modes:['editor'],icon:'italic',shortcut:'Ctrl+I'},
  ...blockCommands
 ],
 menus:[{id:'format',label:'格式',order:10,groups:[['bold','italic']]},{id:'paragraph',label:'段落',order:20,groups:[['paragraph',...headings.map(h=>h.id)],['quote','unordered','ordered']]}],
 toolbars:[{id:'inline',label:'文字格式',order:10,placement:'top',commands:['bold','italic']},{id:'headings',label:'标题',order:20,placement:'top',commands:['heading-1','heading-2','heading-3']},{id:'blocks',label:'段落格式',order:30,placement:'top',commands:['quote','unordered','ordered']}]
};
export const markdownEditCommands:DocumentEditCommandCapability={apiVersion:1,handlers:{bold,italic,...Object.fromEntries(headings.map((h,i)=>[h.id,heading(i+1)])),paragraph,quote,unordered,ordered}};
