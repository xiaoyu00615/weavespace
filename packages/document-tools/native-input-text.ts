/** Translate a native textarea change back to the authoritative text.
 * The DOM normalizes CRLF/CR to LF. Preserve unchanged ranges verbatim.
 * Native input stays available for large buffers; this is not tool/history
 * ownership or a save operation. Runs in linear time, without an offset table.
 */
import {textareaValue} from './textarea-selection.ts';

function splitsPair(text:string,at:number):boolean{
 const a=text.charCodeAt(at-1),b=text.charCodeAt(at);
 return a>=0xd800&&a<=0xdbff&&b>=0xdc00&&b<=0xdfff;
}
function bufferOffset(text:string,offset:number):number{
 let i=0,n=0;
 while(n<offset&&i<text.length){i+=text[i]==='\r'&&text[i+1]==='\n'?2:1;n++;}
 return i;
}

/** The post-input caret helps disambiguate edits among identical LF runs.
 * If the caret cannot describe a single replacement, fall back to the
 * longest common prefix/suffix. Newly inserted line endings are LF, except
 * where an adjacent bare CR would merge two logical lines.
 */
export function reconcileNativeTextareaInput(before:string,after:string,caret:number):string{
 if(!before.includes('\r'))return after;
 const old=textareaValue(before);
 if(old===after)return before;
 let oldEnd=old.length,newEnd=after.length;
 const candidate=caret+old.length-after.length;
 if(Number.isSafeInteger(caret)&&caret>=0&&caret<=after.length&&candidate>=0&&candidate<=old.length
   &&!splitsPair(after,caret)&&!splitsPair(old,candidate)
   &&old.slice(candidate)===after.slice(caret)){
  oldEnd=candidate;newEnd=caret;
 }
 let start=0;
 while(start<oldEnd&&start<newEnd&&old[start]===after[start])start++;
 if(oldEnd===old.length&&newEnd===after.length){
  while(oldEnd>start&&newEnd>start&&old[oldEnd-1]===after[newEnd-1]){oldEnd--;newEnd--;}
 }
 // Do not cut a shared high/low surrogate at the replacement boundary.
 while(start>0&&(splitsPair(old,start)||splitsPair(after,start)))start--;
 while(oldEnd<old.length&&newEnd<after.length&&(splitsPair(old,oldEnd)||splitsPair(after,newEnd))){oldEnd++;newEnd++;}
 const prefix=before.slice(0,bufferOffset(before,start));
 const suffix=before.slice(bufferOffset(before,oldEnd));
 let inserted=after.slice(start,newEnd);
 // A bare CR followed by LF otherwise becomes one CRLF, losing a line.
 // Prefer extending the existing CR to CRLF in this unavoidable adjacency.
 if(prefix.endsWith('\r')&&(inserted.startsWith('\n')||!inserted&&suffix.startsWith('\n')))inserted='\n'+inserted;
 return prefix+inserted+suffix;
}
