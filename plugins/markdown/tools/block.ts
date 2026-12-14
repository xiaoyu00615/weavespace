/** Bounded line-prefix edits. Preserve indentation, BOM, untouched characters
 * and each original line separator. No nested block rewrite or parser upgrade. */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
type Kind='paragraph'|'heading'|'quote'|'unordered'|'ordered';
interface Line{start:number;end:number;eol:string;indent:string;marker:string;body:string;kind:Kind;protected:boolean}
const fence=String.fromCharCode(96,96,96);
function linesOf(text:string):Line[]{
 const lines:Line[]=[];let offset=text.startsWith('\uFEFF')?1:0,inside=false;
 for(const match of text.slice(offset).matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)){
  const [raw,content,eol]=match;
  const start=offset,end=start+content.length;offset+=raw.length;
  const indent=/^[ \t]*/.exec(content)![0],rest=content.slice(indent.length);
  const isFence=rest.startsWith(fence),protectedLine=inside||isFence||rest.startsWith('|')||/^[-*][ \t]+\[[ xX]\](?:[ \t]|$)/.test(rest)||/^(?:-{3,}|\*{3,})[ \t]*$/.test(rest);
  if(isFence)inside=!inside;
  const marker=/^(?:#{1,6}[ \t]+|>[ \t]?|[-*][ \t]+|\d+\.[ \t]+)/.exec(rest)?.[0]??'';
  const kind:Kind=marker.startsWith('#')?'heading':marker.startsWith('>')?'quote':/^\d/.test(marker)?'ordered':marker?'unordered':'paragraph';
  const body=rest.slice(marker.length);
  lines.push({start,end,eol,indent,marker,body,kind,protected:protectedLine||!!marker&&/^(?:#{1,6}[ \t]+|>|[-*][ \t]+|\d+\.[ \t]+)/.test(body)});
  if(!eol)break;
 }
 return lines;
}
function change(input:DocumentEditInput,kind:Kind,level=1):DocumentEditPatch|null{
 const {text,selection}=input;
 // Existing preview recognizes LF and CRLF, but not standalone CR as a block separator.
 // Never silently normalize a legacy CR-only document.
 if(/\r(?!\n)/.test(text))return null;
 const lines=linesOf(text);
 const lo=Math.max(selection.start,text.startsWith('\uFEFF')?1:0),hi=Math.max(lo,selection.end);
 const first=lines.findIndex(l=>lo>=l.start&&lo<=l.end);
 if(first<0)return null;
 // Shell targets ES2022. Walk only the selected range; a selection ending
 // exactly at the next line start must not format that next line.
 let last=first;
 if(hi>lo)while(last+1<lines.length&&lines[last+1].start<hi)last++;
 if(last<first)return null;
 const selected=lines.slice(first,last+1);
 if(selected.some(l=>l.protected))return null;
 const meaningful=selected.filter(l=>l.body.trim()||l.marker);
 if(!meaningful.length&&selected.length!==1)return null;
 const remove=kind==='paragraph'||(['quote','unordered','ordered'].includes(kind)&&meaningful.length>0&&meaningful.every(l=>l.kind===kind));
 let serial=0,position=selected[0].start;
 const map:{line:Line;start:number;prefix:string;body:string}[]=[];
 const parts=selected.map((line,i)=>{
  let prefix=line.marker,body=line.body;
  if(body.trim()||line.marker||selected.length===1&&!remove){
   prefix=remove?'':kind==='heading'?'#'.repeat(level)+' ':kind==='quote'?'> ':kind==='unordered'?'- ':++serial+'. ';
   if(!body.trim()&&!remove)body='文字';
  }
  map.push({line,start:position,prefix,body});
  const value=line.indent+prefix+body+(i===selected.length-1?'':line.eol);position+=value.length;return value;
 });
 const start=selected[0].start,end=selected.at(-1)!.end,replacement=parts.join('');
 function remap(at:number){
  if(at<start)return start;
  if(at>end)return at+replacement.length-(end-start);
  const row=map.find(r=>at>=r.line.start&&at<=r.line.end);
  if(!row)return at+replacement.length-(end-start);
  const offset=at-row.line.start,indent=row.line.indent.length,oldPrefix=row.line.marker.length;
  return row.start+(offset<indent?offset:indent+(offset<indent+oldPrefix?Math.min(offset-indent,row.prefix.length):row.prefix.length+Math.min(offset-indent-oldPrefix,row.body.length)));
 }
 let a=remap(lo),b=remap(hi);
 if(selected.length===1&&lo===hi&&!selected[0].body.trim()&&!remove){
  a=start+selected[0].indent.length+map[0].prefix.length;b=a+map[0].body.length;
 }
 return {start,end,text:replacement,selection:{start:a,end:b,direction:a===b?'none':selection.direction}};
}
export const heading=(level:number)=>(input:DocumentEditInput)=>change(input,'heading',level);
export const paragraph=(input:DocumentEditInput)=>change(input,'paragraph');
export const quote=(input:DocumentEditInput)=>change(input,'quote');
export const unordered=(input:DocumentEditInput)=>change(input,'unordered');
export const ordered=(input:DocumentEditInput)=>change(input,'ordered');
