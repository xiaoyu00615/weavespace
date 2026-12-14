/** Native textarea offsets refer to its LF-normalized value, not the
 * authoritative buffer. Never apply DOM offsets directly to a CRLF buffer.
 */
import {DOCUMENT_EDIT_MAX_LENGTH,type DocumentSelection} from '../contracts/document-edit-command.ts';
import {validateSelection} from './edit-transform.ts';
export function textareaValue(text:string):string{return text.replace(/\r\n?/g,'\n');}
function toBufferOffset(text:string,offset:number):number{
 let i=0,n=0;
 while(n<offset&&i<text.length){if(text[i]==='\r'&&text[i+1]==='\n')i+=2;else i++;n++;}
 return i;
}
function toTextareaOffset(text:string,offset:number):number{
 let n=0;for(let i=0;i<offset;i++){if(text[i]==='\r'&&text[i+1]==='\n')i++;n++;}
 return n;
}
function matches(text:string,dom:string):boolean{
 return typeof text==='string'&&typeof dom==='string'&&text.length<=DOCUMENT_EDIT_MAX_LENGTH&&dom.length<=DOCUMENT_EDIT_MAX_LENGTH&&textareaValue(text)===dom;
}
export function captureTextareaSelection(text:string,dom:string,selection:unknown,composing:boolean):DocumentSelection|null{
 if(composing||!matches(text,dom))return null;
 const s=validateSelection(selection,dom);if(!s)return null;
 return validateSelection({start:toBufferOffset(text,s.start),end:toBufferOffset(text,s.end),direction:s.direction},text);
}
export function restoreTextareaSelection(text:string,dom:string,selection:unknown,composing:boolean):DocumentSelection|null{
 if(composing||!matches(text,dom))return null;
 const s=validateSelection(selection,text);if(!s)return null;
 return validateSelection({start:toTextareaOffset(text,s.start),end:toTextareaOffset(text,s.end),direction:s.direction},dom);
}
