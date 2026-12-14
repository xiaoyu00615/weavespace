/** Shared insertion-only selection helpers. Raw offsets; no text normalization. */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
export const tick=String.fromCharCode(96),fence=tick.repeat(3);
export function insertionRange(input:DocumentEditInput){
 const {text,selection}=input;
 if(/\r(?!\n)/.test(text))return null; // preview cannot represent bare CR blocks
 const start=Math.max(selection.start,text.startsWith('\uFEFF')?1:0),end=Math.max(start,selection.end);
 const lines:{start:number;end:number;body:string;eol:string;protected:boolean}[]=[];
 let pos=text.startsWith('\uFEFF')?1:0,inside=false;
 for(const m of text.slice(pos).matchAll(/([^\r\n]*)(\r\n|\n|$)/g)){
  const [raw,body,eol]=m,trim=body.trimStart(),marker=trim.startsWith(fence);
  lines.push({start:pos,end:pos+body.length,body,eol,protected:inside||marker||trim.startsWith('|')});
  pos+=raw.length;if(marker)inside=!inside;if(!eol)break;
 }
 const first=lines.findIndex(l=>start>=l.start&&start<=l.end);
 if(first<0)return null;
 let last=first;
 if(end>start)while(last+1<lines.length&&lines[last+1].start<end)last++;
 const selected=lines.slice(first,last+1);
 if(selected.some(l=>l.protected))return null;
 const eol=selected.find(l=>l.eol)?.eol??lines.slice(0,first).reverse().find(l=>l.eol)?.eol??'\n';
 return {start,end,first:selected[0],last:selected[selected.length-1],single:first===last,eol};
}
export function insertionPatch(input:DocumentEditInput,start:number,end:number,text:string,a:number,b:number,direction=input.selection.direction):DocumentEditPatch{
 return {start,end,text,selection:{start:a,end:b,direction:a===b?'none':direction}};
}
