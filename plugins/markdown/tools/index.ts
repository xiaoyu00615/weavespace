import type {DocumentToolsCapability} from '../../../packages/contracts/document-tools.ts';
import type {DocumentEditCommandCapability} from '../../../packages/contracts/document-edit-command.ts';
import {bold,italic} from './inline.ts';
export const markdownTools:DocumentToolsCapability={
 apiVersion:1,extensions:['.md','.markdown'],
 commands:[
  {id:'bold',label:'加粗',kind:'edit',modes:['editor'],icon:'bold',shortcut:'Ctrl+B'},
  {id:'italic',label:'斜体',kind:'edit',modes:['editor'],icon:'italic',shortcut:'Ctrl+I'}
 ],
 menus:[{id:'format',label:'格式',order:10,groups:[['bold','italic']]}],
 toolbars:[{id:'inline',label:'文字格式',order:10,placement:'top',commands:['bold','italic']}]
};
export const markdownEditCommands:DocumentEditCommandCapability={apiVersion:1,handlers:{bold,italic}};
