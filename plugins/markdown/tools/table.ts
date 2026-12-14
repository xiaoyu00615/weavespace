/** Non-destructive table tools. All operations preserve preexisting cell bytes
 * and use one atomic patch through the shared editor history.
 */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {insertionRange,insertionPatch} from './insertion-range.ts';
import {selectedTable,MAX_TABLE_ROWS,MAX_TABLE_COLUMNS} from './table-model.ts';
export function insertTable(input:DocumentEditInput):DocumentEditPatch|null{
 const r=insertionRange(input);if(!r)return null;
 const at=r.last.end,prefix=r.last.body.length?r.eol+r.eol:'',suffix=r.last.eol?r.eol:'';
 const value=prefix+['| 列1 | 列2 |','| --- | --- |','| 内容 | 内容 |'].join(r.eol)+suffix;
 const start=at+prefix.length+2;
 return insertionPatch(input,at,at,value,start,start+2,'forward');
}
export function appendTableRow(input:DocumentEditInput):DocumentEditPatch|null{
 const t=selectedTable(input);if(!t||t.rows.length>=MAX_TABLE_ROWS)return null;
 const last=t.rows[t.rows.length-1],eol=last.eol||t.eol;
 const value=eol+'| 内容 |'+'  |'.repeat(t.columns-1),a=t.end+eol.length+2;
 return insertionPatch(input,t.end,t.end,value,a,a+2,'forward');
}
export function appendTableColumn(input:DocumentEditInput):DocumentEditPatch|null{
 const t=selectedTable(input);if(!t||t.columns>=MAX_TABLE_COLUMNS)return null;
 let a=0;
 const value=t.rows.map((r,i)=>{
  const at=r.body.lastIndexOf('|')+1,cell=i===0?' 新列 |':i===1?' --- |':'  |';
  if(i===0)a=t.start+at+1;
  return r.body.slice(0,at)+cell+r.body.slice(at)+(i===t.rows.length-1?'':r.eol);
 }).join('');
 return insertionPatch(input,t.start,t.end,value,a,a+2,'forward');
}
