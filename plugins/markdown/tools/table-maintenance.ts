/** Explicit destructive admission and reversible source-only alignment.
 * Never discard non-selected row content or a populated column.
 */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {insertionPatch} from './insertion-range.ts';
import {selectedTable} from './table-model.ts';
type Table=NonNullable<ReturnType<typeof selectedTable>>;
function selectedCell(input:DocumentEditInput,t:Table){
 const row=t.rows[t.rowIndex],a=input.selection.start-row.start,b=input.selection.end-row.start;
 const index=t.spans[t.rowIndex].findIndex(c=>a>=c.start&&b<=c.end);
 return index<0?null:{row,index,cell:t.spans[t.rowIndex][index],a,b};
}
function joinRows(t:Table,rows:string[]){
 return rows.map((s,i)=>s+(i===rows.length-1?'':t.rows[i].eol)).join('');
}
export function deleteTableRow(input:DocumentEditInput):DocumentEditPatch|null{
 const t=selectedTable(input);if(!t||t.rowIndex<2)return null;
 const row=t.rows[t.rowIndex],first=t.spans[t.rowIndex][0],last=t.spans[t.rowIndex].at(-1)!;
 // Explicit selection must include the complete row from opening to closing pipe.
 if(input.selection.start>row.start+first.start-1||input.selection.end<row.start+last.end+1)return null;
 const start=row.eol?row.start:t.rows[t.rowIndex-1].end;
 const end=row.end+row.eol.length;
 return insertionPatch(input,start,end,'',start,start);
}
export function deleteTableColumn(input:DocumentEditInput):DocumentEditPatch|null{
 const t=selectedTable(input);if(!t||t.columns<=1||t.rowIndex!==0)return null;
 const s=selectedCell(input,t);if(!s||!s.cell.value||s.a!==s.cell.contentStart||s.b!==s.cell.contentEnd)return null;
 // Select the complete header label to remove an otherwise empty column.
 if(t.spans.slice(2).some(row=>row[s.index].value!==''))return null;
 const remaining=t.spans.map(row=>row.filter((_,i)=>i!==s.index));
 if(!remaining[0].some(c=>c.value)||remaining.slice(2).some(row=>row.every(c=>!c.value||/^-{2,}$/.test(c.value))))return null;
 const value=joinRows(t,t.rows.map((row,i)=>{
  const c=t.spans[i][s.index];return row.body.slice(0,c.start)+row.body.slice(c.end+1);
 }));
 const at=t.start+s.cell.start;
 return insertionPatch(input,t.start,t.end,value,at,at);
}
export function formatTable(input:DocumentEditInput):DocumentEditPatch|null{
 const t=selectedTable(input);if(!t)return null;
 const selected=selectedCell(input,t);if(!selected)return null;
 // Source columns align by UTF-16 units, not font-specific display width.
 // The document's content and row separators are not normalized.
 const widths=t.spans[0].map((_,i)=>Math.max(3,...t.spans.map(row=>row[i].value.length)));
 let a=0,b=0,offset=t.start;
 const rows=t.rows.map((row,i)=>{
  const cells=t.spans[i],prefix=row.body.slice(0,cells[0].start),suffix=row.body.slice(cells.at(-1)!.end+1);
  let line=prefix;
  cells.forEach((cell,j)=>{
   const content=i===1?'-'.repeat(widths[j]):cell.value;
   if(i===t.rowIndex&&j===selected.index){
    const map=(v:number)=>offset+line.length+1+Math.max(0,Math.min(content.length,v-cell.contentStart));
    a=map(selected.a);b=map(selected.b);
   }
   line+=' '+content.padEnd(widths[j],' ')+' |';
  });
  line+=suffix;offset+=line.length+row.eol.length;return line;
 });
 return insertionPatch(input,t.start,t.end,joinRows(t,rows),a,b);
}
