import type {DocumentToolsCapability} from '../../../packages/contracts/document-tools.ts';
import type {DocumentEditCommandCapability} from '../../../packages/contracts/document-edit-command.ts';
import {uppercase,lowercase,indent,unindent,trimTrailing} from './transforms.ts';
import {plaintextHelp} from './help.ts';
export const plaintextTools:DocumentToolsCapability={
 apiVersion:1,extensions:['.txt'],help:plaintextHelp,
 commands:[
  {id:'uppercase',label:'转大写',kind:'edit',modes:['editor'],icon:'text'},
  {id:'lowercase',label:'转小写',kind:'edit',modes:['editor'],icon:'text'},
  {id:'indent',label:'增加缩进',kind:'edit',modes:['editor'],icon:'indent'},
  {id:'unindent',label:'减少缩进',kind:'edit',modes:['editor'],icon:'outdent'},
  {id:'trim-trailing',label:'清理行尾空白',kind:'edit',modes:['editor'],icon:'eraser'},
 ],
 menus:[{id:'text',label:'文本',order:10,groups:[['uppercase','lowercase']]},{id:'lines',label:'行操作',order:20,groups:[['indent','unindent'],['trim-trailing']]}],
 toolbars:[{id:'case',label:'大小写',order:10,placement:'top',commands:['uppercase','lowercase']},{id:'indent',label:'缩进',order:20,placement:'top',commands:['indent','unindent']},{id:'clean',label:'清理',order:30,placement:'top',commands:['trim-trailing']}],
};
export const plaintextEditCommands:DocumentEditCommandCapability={apiVersion:1,handlers:{uppercase,lowercase,indent,unindent,'trim-trailing':trimTrailing}};
