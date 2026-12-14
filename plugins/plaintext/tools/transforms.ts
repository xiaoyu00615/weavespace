/** Pure TXT transforms. No DOM, IO, locale-dependent conversion or global rewrite. */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
function patch(input:DocumentEditInput,start:number,end:number,text:string,a:number,b:number):DocumentEditPatch{
 return {start,end,text,selection:{start:a,end:b,direction:a===b?'none':input.selection.direction}};
}
function asciiCase(input:DocumentEditInput,upper:boolean){
 const {text,selection}=input,start=Math.max(text.startsWith('\uFEFF')?1:0,selection.start),end=selection.end;
 if(start>=end)return null;
 const value=text.slice(start,end).replace(upper?/[a-z]/g:/[A-Z]/g,c=>upper?c.toUpperCase():c.toLowerCase());
 return patch(input,start,end,value,start,end);
}
export const uppercase=(input:DocumentEditInput)=>asciiCase(input,true);
export const lowercase=(input:DocumentEditInput)=>asciiCase(input,false);
type Line={start:number;end:number;body:string;eol:string};
function linesOf(text:string){
 const lines:Line[]=[];let pos=text.startsWith('\uFEFF')?1:0;
 for(const m of text.slice(pos).matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)){
  const [raw,body,eol]=m;lines.push({start:pos,end:pos+body.length,body,eol});pos+=raw.length;
  if(!eol)break;
 }
 return lines;
}
function lineEdit(input:DocumentEditInput,kind:'indent'|'unindent'|'trim'){
 const {text,selection}=input,bom=text.startsWith('\uFEFF')?1:0;
 const a=Math.max(bom,selection.start),b=Math.max(bom,selection.end),lines=linesOf(text);
 const first=lines.findIndex(l=>a>=l.start&&a<=l.end);
 if(first<0)return null;
 let last=first;
 if(b>a)for(let i=first+1;i<lines.length&&lines[i].start<b;i++)last=i;
 const selected=lines.slice(first,last+1);
 let result='',next=selected[0].start;
 const maps=selected.map((line,i)=>{
  const leading=kind==='indent'?0:kind==='unindent'?(line.body.match(/^(?:\t| {1,2})/)?.[0].length??0):0;
  const trailing=kind==='trim'?(line.body.match(/[ \t]+$/)?.[0].length??0):0;
  const prefix=kind==='indent'?'  ':'',body=prefix+line.body.slice(leading,line.body.length-trailing);
  const begin=next;
  result+=body+(i===selected.length-1?'':line.eol);
  next+=body.length+line.eol.length;
  return {line,begin,body,leading,prefix:prefix.length};
 });
 const end=selected[selected.length-1].end,start=selected[0].start;
 const map=(offset:number)=>{
  if(offset>end)return start+result.length+(offset-end);
  const m=maps.find(x=>offset>=x.line.start&&offset<=x.line.end);
  if(m)return m.begin+Math.max(0,Math.min(m.body.length,offset-m.line.start-m.leading+m.prefix));
  const prior=maps.find(x=>offset>x.line.end&&offset<x.line.end+x.line.eol.length);
  return prior?prior.begin+prior.body.length+offset-prior.line.end:start;
 };
 return patch(input,start,end,result,map(a),map(b));
}
export const indent=(input:DocumentEditInput)=>lineEdit(input,'indent');
export const unindent=(input:DocumentEditInput)=>lineEdit(input,'unindent');
export const trimTrailing=(input:DocumentEditInput)=>lineEdit(input,'trim');
