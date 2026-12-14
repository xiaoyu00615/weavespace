/** Conservative rectangular table source model. Matches the current preview
 * grammar, not full GFM. Reject ambiguous/ragged/escaped/fenced tables.
 */
import type {DocumentEditInput} from '../../../packages/contracts/document-edit-command.ts';
import {fence} from './insertion-range.ts';
export const MAX_TABLE_ROWS=100,MAX_TABLE_COLUMNS=20;
interface Line{start:number;end:number;body:string;eol:string;pipe:boolean;protected:boolean}
export function selectedTable(input:DocumentEditInput){
 const {text,selection}=input;if(/\r(?!\n)/.test(text))return null;
 const lines:Line[]=[];let pos=text.startsWith('\uFEFF')?1:0,inside=false;
 for(const m of text.slice(pos).matchAll(/([^\r\n]*)(\r\n|\n|$)/g)){
  const [raw,body,eol]=m,trim=body.trimStart(),marker=trim.startsWith(fence);
  lines.push({start:pos,end:pos+body.length,body,eol,pipe:trim.startsWith('|'),protected:inside||marker});
  pos+=raw.length;if(marker)inside=!inside;if(!eol)break;
 }
 const row=lines.findIndex(l=>selection.start>=l.start&&selection.end<=l.end);
 if(row<0||!lines[row].pipe||lines[row].protected)return null;
 let a=row,b=row;
 while(a>0&&lines[a-1].pipe&&!lines[a-1].protected)a--;
 while(b+1<lines.length&&lines[b+1].pipe&&!lines[b+1].protected)b++;
 const rows=lines.slice(a,b+1);
 if(rows.length<2||rows.length>MAX_TABLE_ROWS)return null;
 const cells=rows.map(r=>{
  const raw=r.body.trim();
  if(!raw.endsWith('|')||raw.length<2||/[\\\x60]/.test(raw))return null;
  return raw.slice(1,-1).split('|').map(s=>s.trim());
 });
 const head=cells[0],separator=cells[1];
 if(!head||!separator||head.length<1||head.length>MAX_TABLE_COLUMNS||!head.some(Boolean))return null;
 if(cells.some(c=>!c||c.length!==head.length))return null;
 if(!separator.every(s=>/^---+$/.test(s)))return null;
 if(cells.slice(2).some(c=>c!.every(s=>!s||/^-{2,}$/.test(s))))return null;
 const spans=rows.map(r=>{
  const pipes=Array.from(r.body.matchAll(/\|/g),m=>m.index!);
  return pipes.slice(0,-1).map((pipe,i)=>{
   const start=pipe+1,end=pipes[i+1],raw=r.body.slice(start,end),value=raw.trim();
   const contentStart=start+raw.length-raw.trimStart().length;
   return {start,end,value,contentStart,contentEnd:contentStart+value.length};
  });
 });
 return {rows,spans,rowIndex:row-a,columns:head.length,start:rows[0].start,end:rows[rows.length-1].end,eol:rows[0].eol};
}
