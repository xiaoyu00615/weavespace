/** Bounded, lossless JSON syntax/whitespace transformations.
 * Never materialize JSON objects or convert number lexemes to JS numbers.
 * BOM is tolerated only at offset zero. Comments/JSON5 are not supported.
 */
import {DOCUMENT_EDIT_MAX_LENGTH} from '../../../packages/contracts/document-edit-command.ts';
export const JSON_MAX_DEPTH=64;
type ErrorCode='expected-value'|'expected-key'|'expected-colon'|'expected-separator'|'invalid-string'|'trailing-content'|'depth-limit'|'size-limit';
export interface JsonIssue{readonly code:ErrorCode;readonly offset:number;readonly line:number;readonly column:number}
type Token={readonly raw:string;readonly kind:'open'|'close'|'comma'|'colon'|'value'};
type Parsed={ok:true;tokens:Token[]}|{ok:false;issue:JsonIssue};
function issue(text:string,code:ErrorCode,offset:number):JsonIssue{
 let line=1,column=1;
 for(let i=0;i<offset;i++){
  if(text[i]==='\r'){if(text[i+1]==='\n'&&i+1<offset)i++;line++;column=1;}
  else if(text[i]==='\n'){line++;column=1;}else column++;
 }
 return {code,offset,line,column};
}
export function scanJson(text:string):Parsed{
 if(text.length>DOCUMENT_EDIT_MAX_LENGTH)return {ok:false,issue:issue(text,'size-limit',0)};
 let pos=text.startsWith('\uFEFF')?1:0,error:JsonIssue|null=null;
 const tokens:Token[]=[];
 const fail=(code:ErrorCode,at=pos):false=>{error??=issue(text,code,at);return false;};
 const ws=()=>{while(pos<text.length&&/[ \t\r\n]/.test(text[pos]))pos++;};
 const emit=(kind:Token['kind'],start:number)=>{tokens.push({raw:text.slice(start,pos),kind});};
 const punct=(kind:Token['kind'])=>{const start=pos++;emit(kind,start);};
 function string():boolean{
  const start=pos++;
  while(pos<text.length){
   const ch=text[pos++];
   if(ch==='"'){emit('value',start);return true;}
   if(ch.charCodeAt(0)<32)return fail('invalid-string',pos-1);
   if(ch==='\\'){
    const esc=text[pos++];
    if(esc==='u'){
     for(let i=0;i<4;i++)if(!/^[0-9a-fA-F]$/.test(text[pos++]??''))return fail('invalid-string',Math.min(pos-1,text.length));
    }else if(!esc||!'"\\/bfnrt'.includes(esc))return fail('invalid-string',Math.min(pos-1,text.length));
   }
  }
  return fail('invalid-string',text.length);
 }
 const number=/-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
 function value(depth:number):boolean{
  ws();const ch=text[pos],start=pos;
  if(ch==='"')return string();
  if(ch==='{'||ch==='['){
   if(depth>=JSON_MAX_DEPTH)return fail('depth-limit');
   const object=ch==='{',close=object?'}':']';punct('open');ws();
   if(text[pos]===close){punct('close');return true;}
   for(;;){
    if(object){if(text[pos]!=='"')return fail('expected-key');if(!string())return false;ws();if(text[pos]!==':')return fail('expected-colon');punct('colon');}
    if(!value(depth+1))return false;ws();
    if(text[pos]===close){punct('close');return true;}
    if(text[pos]!==',')return fail('expected-separator');
    punct('comma');ws();
   }
  }
  for(const literal of ['true','false','null'])if(text.startsWith(literal,pos)){pos+=literal.length;emit('value',start);return true;}
  number.lastIndex=pos;const match=number.exec(text);
  if(match){pos=number.lastIndex;emit('value',start);return true;}
  return fail('expected-value');
 }
 if(!value(0))return {ok:false,issue:error!};
 ws();if(pos!==text.length)return {ok:false,issue:issue(text,'trailing-content',pos)};
 return {ok:true,tokens};
}
export type JsonRewrite={ok:true;text:string}|{ok:false;issue:JsonIssue};
/** Only rewrite whitespace outside tokens. Preserve token spelling/order, BOM,
 * first original EOL style for formatting and a final newline if present. */
export function rewriteJson(text:string,mode:'pretty'|'compact'):JsonRewrite{
 const parsed=scanJson(text);if(!parsed.ok)return parsed;
 const eol=text.match(/\r\n|\r|\n/)?.[0]??'\n',ending=text.match(/(?:\r\n|\r|\n)$/)?.[0]??'';
 const parts:string[]=[];let length=0,depth=0;
 const add=(s:string)=>{length+=s.length;if(length>DOCUMENT_EDIT_MAX_LENGTH)return false;parts.push(s);return true;};
 const overflow=():JsonRewrite=>({ok:false,issue:issue(text,'size-limit',0)});
 if(text.startsWith('\uFEFF'))add('\uFEFF');
 for(let i=0;i<parsed.tokens.length;i++){
  const t=parsed.tokens[i],prev=parsed.tokens[i-1];
  if(t.kind==='close')depth--;
  if(mode==='pretty'){
   if(t.kind==='close'&&prev?.kind!=='open'){if(!add(eol+'  '.repeat(depth)))return overflow();}
   else if(prev?.kind==='open'||prev?.kind==='comma'){if(t.kind!=='close'&&!add(eol+'  '.repeat(depth)))return overflow();}
   else if(prev?.kind==='colon'){if(!add(' '))return overflow();}
  }
  if(!add(t.raw))return overflow();
  if(t.kind==='open')depth++;
 }
 if(!add(ending))return overflow();
 return {ok:true,text:parts.join('')};
}
