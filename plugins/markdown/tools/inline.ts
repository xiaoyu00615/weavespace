/** First audited inline formatting commands. Deliberately simple spans:
 * no nested emphasis, multiline wrapping, or mutation of a leading BOM.
 */
import type {DocumentEditInput,DocumentEditPatch} from '../../../packages/contracts/document-edit-command.ts';
import {parseInline} from '../../../packages/markdown/index.ts';
import {tokens,plainSpan} from './insert-inline.ts';
type Kind='strong'|'em';
const fence=String.fromCharCode(96,96,96);
function exactToken(text:string,kind:Kind,value:string):boolean{
 const tokens=parseInline(text);return tokens.length===1&&tokens[0].kind===kind&&tokens[0].value===value;
}
function toggle(input:DocumentEditInput,mark:'**'|'*',kind:Kind):DocumentEditPatch|null{
 const {text,selection}=input,n=mark.length;
 let {start,end}=selection;
 if(text.startsWith('\uFEFF')&&start===0){start=1;end=Math.max(start,end);}
 const original=text.slice(start,end);
 if(/[\r\n]/.test(original))return null;
 const lineStart=start===0?0:Math.max(text.lastIndexOf('\n',start-1),text.lastIndexOf('\r',start-1))+1;
 const prefix=text.slice(0,lineStart);
 const currentLine=text.slice(lineStart).split(/\r\n|\r|\n/,1)[0];
 if(prefix.split(/\r\n|\r|\n/).filter(l=>l.trimStart().startsWith(fence)).length%2===1||currentLine.trimStart().startsWith(fence)||currentLine.includes(String.fromCharCode(96)))return null;
 const spans=tokens(currentLine,lineStart);
 const patch=(a:number,b:number,value:string,lo:number,hi:number):DocumentEditPatch=>({start:a,end:b,text:value,selection:{start:lo,end:hi,direction:lo===hi?'none':selection.direction}});
 const simple=(s:string)=>!!s&&!/[*\x60\[\]\r\n]/.test(s)&&s.trim()===s;
 if(start!==end&&original.startsWith(mark)&&original.endsWith(mark)){
  const body=original.slice(n,-n);
  if(spans.some(t=>t.token.kind===kind&&t.start===start&&t.end===end)&&simple(body)&&exactToken(original,kind,body)&&text[start-1]!=='*'&&text[end]!=='*')return patch(start,end,body,start,start+body.length);
 }
 if(start!==end&&spans.some(t=>t.token.kind===kind&&t.start===start-n&&t.end===end+n)&&simple(original)&&start>=n&&text.slice(start-n,start)===mark&&text.slice(end,end+n)===mark&&text[start-n-1]!=='*'&&text[end+n]!=='*'&&exactToken(mark+original+mark,kind,original))
  return patch(start-n,end+n,original,start-n,end-n);
 if(!plainSpan(spans,start,end,currentLine.length===0))return null;
 if(start===end){
  if(text[start-1]==='*'||text[start]==='*')return null;
  const placeholder='文字';return patch(start,end,mark+placeholder+mark,start+n,start+n+placeholder.length);
 }
 const left=original.length-original.trimStart().length,right=original.length-original.trimEnd().length;
 start+=left;end-=right;
 const body=text.slice(start,end);
 if(start>=end||!simple(body)||text[start-1]==='*'||text[end]==='*'||!exactToken(mark+body+mark,kind,body))return null;
 return patch(start,end,mark+body+mark,start+n,end+n);
}
export const bold=(input:DocumentEditInput)=>toggle(input,'**','strong');
export const italic=(input:DocumentEditInput)=>toggle(input,'*','em');
