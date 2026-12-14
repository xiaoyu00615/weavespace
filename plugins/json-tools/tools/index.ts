import type {DocumentToolsCapability} from '../../../packages/contracts/document-tools.ts';
import type {DocumentEditCommandCapability} from '../../../packages/contracts/document-edit-command.ts';
import {formatJson,compactJson} from './transforms.ts';
import {jsonHelp} from './help.ts';
export const jsonTools:DocumentToolsCapability={
 apiVersion:1,extensions:['.json'],help:jsonHelp,
 commands:[
  {id:'format',label:'格式化 JSON',kind:'edit',modes:['editor'],icon:'code-block'},
  {id:'compact',label:'压缩 JSON',kind:'edit',modes:['editor'],icon:'code'},
 ],
 menus:[{id:'format',label:'JSON 格式',order:10,groups:[['format','compact']]}],
 toolbars:[{id:'format',label:'JSON 工具',order:10,placement:'top',commands:['format','compact']}],
};
export const jsonEditCommands:DocumentEditCommandCapability={apiVersion:1,handlers:{format:formatJson,compact:compactJson}};
