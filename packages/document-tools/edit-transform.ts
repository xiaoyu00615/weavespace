import {DOCUMENT_EDIT_MAX_LENGTH,type DocumentSelection,type DocumentEditInput,type DocumentEditPatch} from '../contracts/document-edit-command.ts';
/** Reject malformed offsets including split surrogate pairs and CRLF pairs. */
function boundary(text:string,n:number):boolean{
 if(!Number.isSafeInteger(n)||n<0||n>text.length)return false;
 if(n===0||n===text.length)return true;
 const a=text.charCodeAt(n-1),b=text.charCodeAt(n);
 return !(a>=0xd800&&a<=0xdbff&&b>=0xdc00&&b<=0xdfff)&&!(a===13&&b===10);
}
function record(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null)return null;
 const own=Reflect.ownKeys(value);if(own.length!==keys.length||own.some(k=>typeof k!=='string'||!keys.includes(k)))return null;
 const out:Record<string,unknown>=Object.create(null);
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return null;out[k]=d.value;}
 return out;
}
export function validateSelection(value:unknown,text:string):DocumentSelection|null{
 try{
  const s=record(value,['start','end','direction']);if(!s)return null;
  const {start,end,direction}=s;
  if(typeof start!=='number'||typeof end!=='number'||start>end||!boundary(text,start)||!boundary(text,end)||direction!=='forward'&&direction!=='backward'&&direction!=='none')return null;
  return Object.freeze({start,end,direction});
 }catch{return null;}
}
export function prepareEditInput(text:string,selection:unknown):DocumentEditInput|null{
 if(typeof text!=='string'||text.length>DOCUMENT_EDIT_MAX_LENGTH)return null;
 const s=validateSelection(selection,text);return s?Object.freeze({text,selection:s}):null;
}
/** One contiguous replacement; all untouched code units are preserved verbatim.
 * This is not a formatter, encoding conversion or implicit save.
 */
export function applyDocumentEditPatch(input:DocumentEditInput,raw:unknown):{text:string;selection:DocumentSelection}|null{
 try{
  const p=record(raw,['start','end','text','selection']);if(!p)return null;
  const {start,end,text}=p;
  if(typeof start!=='number'||typeof end!=='number'||start>end||!boundary(input.text,start)||!boundary(input.text,end)||typeof text!=='string'||text.length>DOCUMENT_EDIT_MAX_LENGTH||input.text.length-(end-start)+text.length>DOCUMENT_EDIT_MAX_LENGTH)return null;
  // Do not remove an existing leading BOM by ordinary edit tool operations.
  if(input.text.startsWith('\uFEFF')&&start===0&&end>0&&!text.startsWith('\uFEFF'))return null;
  const next=input.text.slice(0,start)+text+input.text.slice(end);
  const selection=validateSelection(p.selection,next);
  return selection?Object.freeze({text:next,selection}):null;
 }catch{return null;}
}
/** Read a single own data-function; never evaluate accessors or inherit handlers. */
export function resolveEditHandler(raw:unknown,id:string):((input:DocumentEditInput)=>DocumentEditPatch|null)|null{
 try{
  const d=record(raw,['apiVersion','handlers']);if(!d||d.apiVersion!==1||!d.handlers||typeof d.handlers!=='object'||Array.isArray(d.handlers))return null;
  const handlers=d.handlers,proto=Object.getPrototypeOf(handlers);
  if(proto!==Object.prototype&&proto!==null)return null;
  const keys=Reflect.ownKeys(handlers);
  if(keys.length>128||keys.some(k=>typeof k!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(k)))return null;
  for(const k of keys){const h=Object.getOwnPropertyDescriptor(handlers,k);if(!h||!h.enumerable||!Object.hasOwn(h,'value')||typeof h.value!=='function')return null;}
  const h=Object.getOwnPropertyDescriptor(handlers,id);
  return h&&typeof h.value==='function'?h.value:null;
 }catch{return null;}
}
