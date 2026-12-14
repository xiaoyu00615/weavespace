/** Flat task list source edits; all mutations are one bounded patch.
 * Non-task lists retain their marker on task removal; checking is explicit.
 */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {parseTaskItem} from '../../../packages/markdown/task-item.ts';
import {insertionRange,insertionPatch} from './insertion-range.ts';
interface Row{start:number;end:number;indent:string;prefix:string;body:string;eol:string;task:ReturnType<typeof parseTaskItem>}
function transform(input:DocumentEditInput,check:boolean):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r)return null;
 const start=r.first.start,end=r.last.end;
 const rows:Row[]=[];let pos=start;
 for(const m of input.text.slice(start,end).matchAll(/([^\r\n]*)(\r\n|\n|$)/g)){
  const [raw,line,eol]=m,indent=/^[ \t]*/.exec(line)![0],rest=line.slice(indent.length);
  const task=parseTaskItem(line),bullet=/^[-*][ \t]+/.exec(rest)?.[0]??'';
  const prefix=task?.prefix??bullet,body=task?.body??rest.slice(bullet.length);
  if(rest.trim()&&!task&&(/^(?:#{1,6}(?:[ \t]|$)|>|[0-9]+\.[ \t]|[-*]{3,}[ \t]*$)/.test(rest)||/^\[[ xX]\](?:[ \t]|$)/.test(body)||/^(?:[-*][ \t]+|>|#{1,6}[ \t]+)/.test(body)))return null;
  rows.push({start:pos,end:pos+line.length,indent,prefix,body,eol,task});pos+=raw.length;if(!eol)break;
 }
 const meaningful=rows.filter(l=>l.body.trim());
 if(!meaningful.length&&(check||rows.length!==1||r.start!==r.end))return null;
 if(check&&meaningful.some(l=>!l.task))return null;
 const allTasks=meaningful.length>0&&meaningful.every(l=>!!l.task),allChecked=allTasks&&meaningful.every(l=>l.task?.checked===true);
 const maps:{row:Row;start:number;prefix:string;body:string}[]=[];
 let next=start;
 const value=rows.map(row=>{
  let {prefix,body}=row;
  if(row.body.trim()){
   if(check&&row.task)prefix=row.task.bullet+'['+(allChecked?' ':'x')+']'+row.task.space;
   else if(allTasks&&row.task)prefix=row.task.bullet;
   else if(!row.task)prefix=(row.prefix||'- ')+'[ ] ';
  }else if(!check&&rows.length===1){prefix='- [ ] ';body='任务';}
  maps.push({row,start:next,prefix,body});
  const part=row.indent+prefix+body+row.eol;next+=part.length;return part;
 }).join('');
 function remap(at:number){
  const m=maps.find(x=>at>=x.row.start&&at<=x.row.end);
  if(!m)return at+value.length-(end-start);
  const offset=at-m.row.start,i=m.row.indent.length,p=m.row.prefix.length;
  return m.start+(offset<i?offset:i+(offset<i+p?Math.min(offset-i,m.prefix.length):m.prefix.length+Math.min(offset-i-p,m.body.length)));
 }
 let a=remap(r.start),b=remap(r.end);
 if(!meaningful.length){a=start+maps[0].row.indent.length+maps[0].prefix.length;b=a+maps[0].body.length;}
 return insertionPatch(input,start,end,value,a,b);
}
export const taskList=(input:DocumentEditInput)=>transform(input,false);
export const taskCheck=(input:DocumentEditInput)=>transform(input,true);
