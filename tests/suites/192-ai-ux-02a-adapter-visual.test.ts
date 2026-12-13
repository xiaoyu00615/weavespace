import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
type Visual={version:1;displayName?:string;description?:string;icon:{viewBox:readonly number[];shapes:readonly unknown[]}};
type Contribution={matches:(endpoint:string,model:string)=>boolean;visual?:unknown};
type Resolved={source:'plugin'|'builtin'|'default';visual:Visual;diagnostic?:'conflict'|'invalid'};
type Codec={parseAiAdapterVisual(v:unknown):Visual|null;defaultAiAdapterVisual():Visual};
type Resolver={resolveAdapterVisual(endpoint:URL,model:string,active:readonly Contribution[],builtins?:readonly Contribution[]):Resolved};
async function codec():Promise<Codec>{
 const path=new URL('../../packages/contracts/ai-adapter-visual.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-02A expected missing visual codec');
 return import(path.href) as Promise<Codec>;
}
async function registry():Promise<Resolver>{
 const path=new URL('../../packages/ai/adapters/visual-registry.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-02A expected missing visual registry');
 return import(path.href) as Promise<Resolver>;
}
const pathShape=()=>({kind:'path',fill:'none',stroke:'currentColor',strokeWidth:1.6,commands:[['M',4,20],['L',12,4],['L',20,20],['M',8,15],['L',16,15]]});
const visual=(name='Fixture')=>({version:1,displayName:name,description:'静态测试',icon:{viewBox:[0,0,24,24],shapes:[pathShape()]}});
const endpoint=new URL('https://apihub.agnes-ai.cn/v1/chat/completions'),model='agnes-3.0-flash';
const match=(href:string,m:string)=>href===endpoint.href&&m===model;
const plugin:Contribution={matches:match,visual:visual('Plugin')};
const builtin:Contribution={matches:match,visual:visual('Builtin')};
test('AIUX02A-V01 valid bounded static shapes and deep immutable copies',async()=>{
 const p=await codec(),v=visual();
 v.icon.shapes.push({kind:'circle',fill:'currentColor',stroke:'none',strokeWidth:1.6,cx:12,cy:12,r:2} as never);
 v.icon.shapes.push({kind:'rect',fill:'none',stroke:'currentColor',strokeWidth:1.6,x:2,y:3,width:10,height:8,rx:2} as never);
 const parsed=p.parseAiAdapterVisual(v);assert.ok(parsed);
 assert.deepEqual(parsed,v);assert.notEqual(parsed,v);assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.icon)&&Object.isFrozen(parsed.icon.shapes)&&Object.isFrozen(parsed.icon.shapes[0]));
 const d=p.defaultAiAdapterVisual();assert.ok(p.parseAiAdapterVisual(d));assert.ok(Object.isFrozen(d));
});
test('AIUX02A-V02 injection, raw SVG, foreignObject, URL, arbitrary attributes rejected',async()=>{
 const p=await codec(),v=visual(),shape=pathShape();
 for(const injected of [
  {...v,html:'<script>alert(1)</script>'},{...v,icon:'<svg onload="x()"/>'},
  {...v,icon:{...v.icon,href:'https://example.invalid/a'}},
  ...[{...shape,kind:'foreignObject'},{...shape,kind:'script'},{...shape,onload:'alert(1)'},{...shape,fill:'url(https://example.invalid/x)'},{...shape,style:'fill:red'},{...shape,commands:'M 1 1'},{...shape,d:'M 1 1'}].map(s=>({...v,icon:{...v.icon,shapes:[s]}}))
 ])assert.equal(p.parseAiAdapterVisual(injected),null);
});
test('AIUX02A-V03 bounded numbers, geometry, arity and commands',async()=>{
 const p=await codec(),v=visual(),s=pathShape();
 for(const shapes of [
  [],Array.from({length:9},pathShape),[{...s,commands:[['L',1,2]]}],[{...s,commands:[['M',-1,2]]}],[{...s,commands:[['M',25,2]]}],[{...s,commands:[['M',NaN,2]]}],[{...s,commands:[['M',-0,2]]}],[{...s,commands:[['M',1,2],['A',1,2,3]]}],[{...s,commands:[['M',1]]}],[{...s,commands:[['M',1,2],['Z',1]]}],[{...s,strokeWidth:99}],[{...s,stroke:'none'}],[{...s,commands:Array.from({length:33},()=>['M',1,2])}],
  [{kind:'circle',fill:'none',stroke:'currentColor',strokeWidth:1,cx:23,cy:12,r:3}],[{kind:'rect',fill:'none',stroke:'currentColor',strokeWidth:1,x:1,y:1,width:10,height:2,rx:2}]
 ])assert.equal(p.parseAiAdapterVisual({...v,icon:{...v.icon,shapes}}),null);
 assert.equal(p.parseAiAdapterVisual({...v,icon:{...v.icon,viewBox:[0,0,100,100]}}),null);
});
test('AIUX02A-V04 no getter evaluation, extra keys, prototypes or unbounded text',async()=>{
 const p=await codec(),v=visual();let calls=0;
 const getter=Object.defineProperty({...v},'displayName',{enumerable:true,get(){calls++;throw Error('not evaluated');}});
 const arr=[pathShape()];Object.defineProperty(arr,'extra',{value:true});
 for(const x of [getter,Object.assign(Object.create({inherited:true}),v),{...v,displayName:'x'.repeat(129)},{...v,displayName:'bad\ud800'},{...v,description:'bad\ntext'},{...v,icon:{...v.icon,shapes:arr}},{...v,[Symbol('hidden')]:1}])assert.equal(p.parseAiAdapterVisual(x),null);
 assert.equal(calls,0);
});
test('AIUX02A-V05 exact match and deterministic fallback plugin > builtin > default',async()=>{
 const p=await registry(),c=await codec();
 assert.equal(p.resolveAdapterVisual(endpoint,model,[plugin],[builtin]).source,'plugin');
 assert.equal(p.resolveAdapterVisual(endpoint,model,[],[builtin]).source,'builtin');
 assert.equal(p.resolveAdapterVisual(endpoint,model,[{matches:match}],[builtin]).source,'builtin');
 assert.deepEqual(p.resolveAdapterVisual(endpoint,model,[],[]).visual,c.defaultAiAdapterVisual());
 for(const [e,m] of [[new URL('https://wrong.example/v1/chat/completions'),model],[new URL('https://apihub.agnes-ai.cn/v2/chat/completions'),model],[endpoint,'agnes-3.0-flash-extra']] as const)assert.equal(p.resolveAdapterVisual(e,m,[plugin],[builtin]).source,'default');
});
test('AIUX02A-V06 conflict or malicious matching contribution fails to default, not install order',async()=>{
 const p=await registry(),other={matches:match,visual:visual('Other')};
 for(const entries of [[plugin,other],[other,plugin]]){
  const r=p.resolveAdapterVisual(endpoint,model,entries,[builtin]);assert.equal(r.source,'default');assert.equal(r.diagnostic,'conflict');
 }
 for(const bad of [{matches:match,visual:{...visual(),icon:'<script/>'}},{matches(){throw Error('private');},visual:visual()}]){
  const r=p.resolveAdapterVisual(endpoint,model,[bad],[builtin]);assert.equal(r.source,'default');assert.equal(r.diagnostic,'invalid');
 }
});
test('AIUX02A-V07 current activation changes icon, never alters source identity or legacy parser',async()=>{
 const p=await registry();
 const snapshot=Object.freeze({profileId:'profile',label:'Historical label',wireModel:model});
 const before=JSON.stringify(snapshot);
 const first=p.resolveAdapterVisual(endpoint,snapshot.wireModel,[plugin]);
 const off=p.resolveAdapterVisual(endpoint,snapshot.wireModel,[]);
 const again=p.resolveAdapterVisual(endpoint,snapshot.wireModel,[plugin]);
 assert.equal(first.source,'plugin');assert.equal(off.source,'default');assert.deepEqual(first,again);assert.equal(JSON.stringify(snapshot),before);
});

test('AIUX02A-V08 global command ceiling, sparse arrays and command accessors',async()=>{
 const p=await codec(),v=visual(),s=pathShape();let reads=0;
 const command=Object.defineProperty(['M',2,3],1,{enumerable:true,get(){reads++;return 2;}});
 const sparse=new Array(2);sparse[1]=s;
 for(const shapes of [sparse,[{...s,commands:[command]}],Array.from({length:3},()=>({...s,commands:Array.from({length:22},()=>['M',1,2])}))])assert.equal(p.parseAiAdapterVisual({...v,icon:{...v.icon,shapes}}),null);
 assert.equal(reads,0);
});
test('AIUX02A-V09 invalid builtin and getter contribution safely default without executing getter',async()=>{
 const p=await registry();let reads=0;
 const getter=Object.defineProperty({matches:match},'visual',{get(){reads++;return visual();}});
 assert.equal(p.resolveAdapterVisual(endpoint,model,[getter]).diagnostic,'invalid');
 assert.equal(reads,0);
 assert.equal(p.resolveAdapterVisual(endpoint,model,[],[builtin,{...builtin}]).diagnostic,'conflict');
 assert.equal(p.resolveAdapterVisual(endpoint,model,[{matches:match,visual:null}],[builtin]).source,'default');
});
