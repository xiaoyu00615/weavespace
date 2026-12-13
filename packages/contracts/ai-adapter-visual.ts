/** Shared, data-only SVG grammar. No markup, URL, arbitrary attributes or code. */
export type SvgPaint='none'|'currentColor';
export type SvgCommand=readonly ['M'|'L',number,number]|readonly ['C',number,number,number,number,number,number]|readonly ['Q',number,number,number,number]|readonly ['Z'];
interface Paint {readonly fill:SvgPaint;readonly stroke:SvgPaint;readonly strokeWidth:number}
export type SvgShape=
 | (Paint&{readonly kind:'path';readonly commands:readonly SvgCommand[]})
 | (Paint&{readonly kind:'circle';readonly cx:number;readonly cy:number;readonly r:number})
 | (Paint&{readonly kind:'rect';readonly x:number;readonly y:number;readonly width:number;readonly height:number;readonly rx:number});
export interface AiAdapterVisual {
 readonly version:1;readonly displayName?:string;readonly description?:string;
 readonly icon:{readonly viewBox:readonly [0,0,24,24];readonly shapes:readonly SvgShape[]};
}
function record(v:unknown,required:readonly string[],optional:readonly string[]=[]):Record<string,unknown>|null{
 if(!v||typeof v!=='object'||Array.isArray(v))return null;
 const proto=Object.getPrototypeOf(v);
 if(proto!==Object.prototype&&proto!==null)return null;
 const keys=Reflect.ownKeys(v);
 if(keys.length<required.length||keys.length>required.length+optional.length)return null;
 const out:Record<string,unknown>=Object.create(null);
 for(const k of keys){
  if(typeof k!=='string'||(!required.includes(k)&&!optional.includes(k)))return null;
  const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!d.enumerable||!('value' in d))return null;
  out[k]=d.value;
 }
 return required.every(k=>Object.hasOwn(out,k))?out:null;
}
function array(v:unknown,max:number,min=1):unknown[]|null{
 if(!Array.isArray(v)||Object.getPrototypeOf(v)!==Array.prototype)return null;
 const len=Object.getOwnPropertyDescriptor(v,'length')?.value;
 if(typeof len!=='number'||!Number.isInteger(len)||len<min||len>max||Reflect.ownKeys(v).length!==len+1)return null;
 const out:unknown[]=[];
 for(let i=0;i<len;i++){const d=Object.getOwnPropertyDescriptor(v,String(i));if(!d||!d.enumerable||!('value' in d))return null;out.push(d.value);}
 return out;
}
function unicode(s:string):boolean{
 for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){const n=s.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}else if(c>=0xdc00&&c<=0xdfff)return false;}
 return true;
}
function text(v:unknown,n:number):v is string{
 return typeof v==='string'&&v.length>0&&v.length<=2*n&&v.trim()===v&&Array.from(v).length<=n&&unicode(v)&&!/[\u0000-\u001f\u007f-\u009f]/.test(v);
}
function num(v:unknown,min=0,max=24):v is number{
 return typeof v==='number'&&Number.isFinite(v)&&!Object.is(v,-0)&&v>=min&&v<=max;
}
function paint(v:unknown):v is SvgPaint{return v==='none'||v==='currentColor';}
const arity:Readonly<Record<string,number>>=Object.freeze({M:3,L:3,C:7,Q:5,Z:1});
function shape(v:unknown):SvgShape|null{
 if(!v||typeof v!=='object'||Array.isArray(v))return null;
 const kind=Object.getOwnPropertyDescriptor(v,'kind');
 if(!kind||!('value' in kind))return null;
 const k=kind.value;
 const fields=k==='path'?['commands']:k==='circle'?['cx','cy','r']:k==='rect'?['x','y','width','height','rx']:null;
 if(!fields)return null;
 const r=record(v,['kind','fill','stroke','strokeWidth',...fields]);
 if(!r||!paint(r.fill)||!paint(r.stroke)||(r.fill==='none'&&r.stroke==='none')||!num(r.strokeWidth,0.5,3))return null;
 const p={fill:r.fill,stroke:r.stroke,strokeWidth:r.strokeWidth};
 if(k==='circle'){
  const {cx,cy,r:radius}=r;
  if(!num(cx)||!num(cy)||!num(radius)||radius<=0||cx-radius<0||cy-radius<0||cx+radius>24||cy+radius>24)return null;
  return Object.freeze({...p,kind:'circle',cx,cy,r:radius});
 }
 if(k==='rect'){
  const {x,y,width,height,rx}=r;
  if(!num(x)||!num(y)||!num(width)||!num(height)||!num(rx)||width<=0||height<=0||x+width>24||y+height>24||rx>Math.min(width,height)/2)return null;
  return Object.freeze({...p,kind:'rect',x,y,width,height,rx});
 }
 const list=array(r.commands,32);if(!list)return null;
 const commands:SvgCommand[]=[];
 for(const value of list){
  const c=array(value,7);if(!c)return null;
  const op=c[0];
  if(typeof op!=='string'||!Object.hasOwn(arity,op)||c.length!==arity[op]||(!commands.length&&op!=='M')||!c.slice(1).every(n=>num(n)))return null;
  commands.push(Object.freeze(c) as unknown as SvgCommand);
 }
 return Object.freeze({...p,kind:'path',commands:Object.freeze(commands)});
}
export function parseAiAdapterVisual(value:unknown):AiAdapterVisual|null{
 try{
  const r=record(value,['version','icon'],['displayName','description']);
  if(!r||r.version!==1||Object.hasOwn(r,'displayName')&&!text(r.displayName,128)||Object.hasOwn(r,'description')&&!text(r.description,240))return null;
  const icon=record(r.icon,['viewBox','shapes']);if(!icon)return null;
  const box=array(icon.viewBox,4,4);
  if(!box||!box.every((v,i)=>num(v)&&v===[0,0,24,24][i]))return null;
  const rows=array(icon.shapes,8);if(!rows)return null;
  const shapes:SvgShape[]=[];let total=0;
  for(const row of rows){const s=shape(row);if(!s)return null;if(s.kind==='path')total+=s.commands.length;if(total>64)return null;shapes.push(s);}
  return Object.freeze({version:1,...(typeof r.displayName==='string'?{displayName:r.displayName}:{}),...(typeof r.description==='string'?{description:r.description}:{}),icon:Object.freeze({viewBox:Object.freeze([0,0,24,24] as const),shapes:Object.freeze(shapes)})});
 }catch{return null;}
}
const outline={fill:'none',stroke:'currentColor',strokeWidth:1.6};
const DEFAULT=parseAiAdapterVisual({version:1,icon:{viewBox:[0,0,24,24],shapes:[
 {...outline,kind:'rect',x:4,y:7,width:16,height:13,rx:3},
 {...outline,kind:'path',commands:[['M',12,3],['L',12,7],['M',1.5,12],['L',1.5,16],['M',22.5,12],['L',22.5,16],['M',9,16],['L',15,16]]},
 {kind:'circle',fill:'currentColor',stroke:'none',strokeWidth:1.6,cx:8.5,cy:12,r:1},
 {kind:'circle',fill:'currentColor',stroke:'none',strokeWidth:1.6,cx:15.5,cy:12,r:1}
]}});
if(!DEFAULT)throw Error('Invalid bundled default adapter visual');
export function defaultAiAdapterVisual():AiAdapterVisual{return DEFAULT!;}

/** Current authorized model visual, never a historical provider identity proof. */
export interface AiModelVisual {
 readonly profileId:string;readonly wireModel:string;readonly source:'plugin'|'builtin'|'default';readonly visual:AiAdapterVisual;readonly diagnostic?:'conflict'|'invalid';
}

/** Strict renderer boundary. Reject an ambiguous list rather than picking by order. */
export function parseAiModelVisuals(value:unknown):readonly AiModelVisual[]|null{
 try{
  const rows=array(value,32,0);if(!rows)return null;
  const ids=new Set<string>(),out:AiModelVisual[]=[];
  for(const value of rows){
   const r=record(value,['profileId','wireModel','source','visual'],['diagnostic']);
   if(!r||typeof r.profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(r.profileId)||ids.has(r.profileId)||
    !text(r.wireModel,256)||(r.source!=='plugin'&&r.source!=='builtin'&&r.source!=='default')||
    (Object.hasOwn(r,'diagnostic')&&(r.source!=='default'||(r.diagnostic!=='invalid'&&r.diagnostic!=='conflict'))))return null;
   const visual=parseAiAdapterVisual(r.visual);if(!visual)return null;
   ids.add(r.profileId);
   // A source marked default is always the bundled robot, never arbitrary art.
   out.push(Object.freeze({profileId:r.profileId,wireModel:r.wireModel,source:r.source,
    visual:r.source==='default'?defaultAiAdapterVisual():visual,...(r.diagnostic==='conflict'||r.diagnostic==='invalid'?{diagnostic:r.diagnostic}:{})}));
  }
  return Object.freeze(out);
 }catch{return null;}
}
export function selectAiModelVisual(rows:readonly AiModelVisual[],profileId:string|undefined,wireModel:string|undefined):AiModelVisual|undefined{
 if(!profileId||!wireModel)return undefined;
 const matching=rows.filter(r=>r.profileId===profileId&&r.wireModel===wireModel);
 return matching.length===1?matching[0]:undefined;
}
