import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync} from 'node:fs';
import {createAiWorkState} from '../../plugins/ai-chat/work-state.ts';
type Key={key:string;shiftKey?:boolean;ctrlKey?:boolean;altKey?:boolean;metaKey?:boolean;repeat?:boolean;isComposing?:boolean;keyCode?:number;defaultPrevented?:boolean};
type Gate={draft:string;inputDisabled:boolean;sendDisabled:boolean;busy:boolean;composing:boolean};
type Policy={composerKeyIntent(event:Key,composing?:boolean):'native'|'send'|'blocked';canSubmitComposer(g:Gate):boolean;measureComposerHeight(scrollHeight:number,borderPixels:number,min?:number,max?:number):{height:number;overflow:boolean}};
async function policy():Promise<Policy>{
 const path=new URL('../../plugins/ai-chat/composer-policy.ts',import.meta.url);
 assert.ok(existsSync(path),'AI-UX-04 expected missing composer policy');
 return import(path.href) as Promise<Policy>;
}
test('AIUX04-K01 explicit Enter and Ctrl+Enter send; Shift newline; unrelated keys native',async()=>{
 const p=await policy();
 assert.equal(p.composerKeyIntent({key:'Enter'}),'send');
 assert.equal(p.composerKeyIntent({key:'Enter',ctrlKey:true}),'send');
 for(const e of [{key:'Enter',shiftKey:true},{key:'Enter',ctrlKey:true,shiftKey:true},{key:'Enter',altKey:true},{key:'Enter',metaKey:true},{key:'Escape'},{key:'ArrowUp'},{key:'Enter',defaultPrevented:true}])assert.equal(p.composerKeyIntent(e),'native');
});
test('AIUX04-K02 IME candidate confirmation never intercepted; repeated send keys blocked',async()=>{
 const p=await policy();
 for(const e of [{key:'Enter',isComposing:true},{key:'Enter',keyCode:229},{key:'Enter',ctrlKey:true,isComposing:true},{key:'Enter',repeat:true,isComposing:true}])assert.equal(p.composerKeyIntent(e),'native');
 assert.equal(p.composerKeyIntent({key:'Enter'},true),'native');
 assert.equal(p.composerKeyIntent({key:'Enter',repeat:true}),'blocked');
 assert.equal(p.composerKeyIntent({key:'Enter',repeat:true,ctrlKey:true}),'blocked');
 assert.equal(p.composerKeyIntent({key:'Enter',repeat:true,shiftKey:true}),'native');
});
test('AIUX04-K03 all input, history, busy, IME, blank and bounded length gates',async()=>{
 const p=await policy(),g={draft:'你好😀',inputDisabled:false,sendDisabled:false,busy:false,composing:false};
 assert.equal(p.canSubmitComposer(g),true);
 for(const key of ['inputDisabled','sendDisabled','busy','composing'] as const)assert.equal(p.canSubmitComposer({...g,[key]:true}),false);
 for(const draft of ['',' \n\t ','x'.repeat(16385)])assert.equal(p.canSubmitComposer({...g,draft}),false);
 assert.equal(p.canSubmitComposer({...g,draft:'x'.repeat(16384)}),true);
});
test('AIUX04-K04 deterministic height clamps, overflow only when required',async()=>{
 const p=await policy();
 assert.deepEqual(p.measureComposerHeight(24,2),{height:48,overflow:false});
 assert.deepEqual(p.measureComposerHeight(73.4,2),{height:76,overflow:false});
 assert.deepEqual(p.measureComposerHeight(174,2),{height:176,overflow:false});
 assert.deepEqual(p.measureComposerHeight(175,2),{height:176,overflow:true});
 assert.deepEqual(p.measureComposerHeight(1000,2),{height:176,overflow:true});
 for(const [a,b] of [[NaN,2],[-1,2],[20,Infinity],[20,-1]])assert.deepEqual(p.measureComposerHeight(a,b),{height:48,overflow:false});
 assert.deepEqual(p.measureComposerHeight(20,2,100,80),{height:48,overflow:false});
});
test('AIUX04-K05 existing synchronous admission and exact acknowledged draft retained',async()=>{
 const p=await policy(),w=createAiWorkState(),a={projectId:'a',projectDataId:'data-a',sessionId:'one'},b={...a,sessionId:'two'};
 w.setMessage(a,'first');w.setMessage(b,'second');
 const gate=()=>p.canSubmitComposer({draft:w.message(a),inputDisabled:false,sendDisabled:false,busy:w.isBusy(),composing:false});
 assert.equal(gate(),true);
 const finish=w.begin();assert.ok(finish);assert.equal(gate(),false);assert.equal(w.begin(),null);assert.equal(w.discardDrafts(),false);
 w.commitMessage(a,'different');assert.equal(w.message(a),'first');
 finish();assert.equal(gate(),true);w.commitMessage(a,'first');assert.equal(w.message(a),'');assert.equal(w.message(b),'second');
});
test('AIUX04-K06 blocked history allows draft edits but not submission; no cross-session draft deletion',async()=>{
 const p=await policy(),w=createAiWorkState(),a={projectId:'a',projectDataId:'data-a',sessionId:'one'},b={...a,projectDataId:'different'};
 w.setMessage(a,'draft');w.setMessage(b,'other');
 assert.equal(p.canSubmitComposer({draft:w.message(a),inputDisabled:false,sendDisabled:true,busy:false,composing:false}),false);
 w.setMessage(a,'changed');w.commitMessage(a,'draft');assert.equal(w.message(a),'changed');assert.equal(w.message(b),'other');
});


test('CHATUX04-C01 current capacity uses the single default and counts UTF-16 rather than tokens',async()=>{
 const {composerInputCapacity,CURRENT_COMPOSER_INPUT_LIMIT}=await import('../../plugins/ai-chat/composer-policy.ts');
 const {AI_MODEL_PARAMETER_DEFAULTS}=await import('../../packages/contracts/ai-model-parameters.ts');
 assert.equal(CURRENT_COMPOSER_INPUT_LIMIT,AI_MODEL_PARAMETER_DEFAULTS.maxInputChars);
 assert.deepEqual(composerInputCapacity('中😀'),{used:3,maxChars:16384,fraction:3/16384,near:false,over:false});
 assert.deepEqual(composerInputCapacity(''),{used:0,maxChars:16384,fraction:0,near:false,over:false});
 assert.deepEqual(composerInputCapacity('abc',2),{used:3,maxChars:2,fraction:1,near:true,over:true});
 assert.equal(composerInputCapacity('x'.repeat(14745)).near,false);assert.equal(composerInputCapacity('x'.repeat(14746)).near,true);
 assert.equal(composerInputCapacity('x'.repeat(16384)).over,false);assert.equal(composerInputCapacity('x'.repeat(16385)).over,true);
 for(const n of [0,-1,NaN,2.5,Infinity])assert.throws(()=>composerInputCapacity('a',n),RangeError);
});
