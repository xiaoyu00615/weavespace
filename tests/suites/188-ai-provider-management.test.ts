import assert from 'node:assert/strict';
import {parseAiApprovedParameterViews} from '../../packages/contracts/ai-approved-parameter-view.ts';
import {createDiagnosticRecorder,type Logger} from '../../packages/observability/index.ts';
import {test,type TestContext} from 'node:test';
import {mkdtempSync,rmSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {createProviderManagement,type ProviderSaveApproval} from '../../apps/server/src/ai-provider-management.ts';
import {createApprovalPreference} from '../../apps/server/src/ai-approval-preference.ts';
import {validateApprovalMode} from '../../apps/server/src/ai-startup.ts';
import {parseStartup} from '../../apps/server/src/startup-args.ts';
import {providerSaveApprovalText} from '../../apps/server/src/ai-provider-save-approval.ts';
const signal=()=>new AbortController().signal;
const permit=()=>true;
const catalog=(url='https://example.test/v1',wire='wire-a')=>({version:2,providers:[{id:'p',name:'Provider',protocol:'openai-chat-completions',baseUrl:url,enabled:true,models:[{id:'m',modelId:wire,displayName:'Model',enabled:true}]}]});
const key=(providerId:string,secret:string)=>({providerId,operation:'set',secret});
function fixture(t:TestContext,legacyMode=false,approvalMode?:'personal'|'strict',editable=false,diagnosticLogger?:Logger){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-cfg06-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const keys=new Map<string,string>(),vault={read:(k:string)=>keys.get(k)??null,write:(k:string,v:string)=>{keys.set(k,v);return true;},remove:(k:string)=>keys.delete(k)};
 const legacy=createApprovedCatalogStore(root,vault),store=createApprovedProviderStore(root,vault);
 const old={id:'old',label:'Legacy',model:'wire-old',endpoint:'https://example.test/v1/chat/completions'};
 if(legacyMode){legacy.save([old]);vault.write(createHash('sha256').update(JSON.stringify(['weavespace-ai-v1',old.id,old.endpoint])).digest('hex'),'old-fixture-key');}
 const requests:{url:string;auth:string|null;body:unknown}[]=[],approvals:ProviderSaveApproval[]=[];
 let approve=true,authorized=true;
 const fetcher:typeof fetch=async(input,init)=>{
  requests.push({url:String(input),auth:new Headers(init?.headers).get('authorization'),body:JSON.parse(String(init?.body??'null'))});
  return new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
 };
 let decision=true,modeApprovals=0;
 const preference=createApprovalPreference(root,vault);
 const build=()=>createProviderManagement({store,legacy,diagnosticLogger,models:{catalog:legacyMode?[old]:[],vault,canUse:()=>true,canManage:()=>true,fetcher},storeScope:process.platform==='win32'?root.toLowerCase():root,actorId:'actor',authorize:()=>authorized,approvalMode:editable?(approvalMode??preference.read()):approvalMode,...(editable?{modePreference:preference,approveMode:async()=>{modeApprovals++;return decision;}}:{}),approveSave:async d=>{approvals.push(d);return approve;},approveProbe:async()=>{if(approvalMode==='personal')throw Error('personal must not invoke native approval');return true;}});
 return {build,store,legacy,requests,approvals,preference,modeApprovals:()=>modeApprovals,denyMode:()=>{decision=false;},allowMode:()=>{decision=true;},denyApproval:()=>{approve=false},revoke:()=>{authorized=false}};
}
test('CFG06-01 confirmed save changes next model request without recreating Host manager',async t=>{
 const f=fixture(t),m=f.build();
 assert.equal(m.models(),null);
 assert.equal((await m.save(catalog(),[key('p','fixture-a')],null,permit,signal())).status,'ready');
 const first=m.models()!,before=m.state();
 assert.equal((await first.run('actor','m',[{role:'user',content:'hello'}],()=>{})).status,'completed');
 assert.equal((await m.save(catalog('https://other.test/v1','wire-b'),[key('p','fixture-b')],before.revision,permit,signal())).status,'ready');
 assert.equal((await m.models()!.run('actor','m',[{role:'user',content:'hello'}],()=>{})).status,'completed');
 assert.equal((await first.run('actor','m',[{role:'user',content:'hello'}],()=>{})).status,'completed');
 assert.deepEqual(f.requests.map(r=>[r.url,r.auth]),[['https://example.test/v1/chat/completions','Bearer fixture-a'],['https://other.test/v1/chat/completions','Bearer fixture-b'],['https://example.test/v1/chat/completions','Bearer fixture-a']]);
 assert.equal(f.build().state().catalog.providers[0].models[0].modelId,'wire-b');
 assert.ok(f.approvals.every(a=>!providerSaveApprovalText(a).includes('fixture-')));
});
test('CFG06-02 authenticated legacy projection and first approved save preserve key',async t=>{
 const f=fixture(t,true),m=f.build(),old=m.state();
 assert.ok(old.revision?.startsWith('legacy:'));assert.deepEqual(old.configuredProviderIds,['old']);
 assert.equal((await m.save(old.catalog,[],old.revision,permit,signal())).status,'ready');
 assert.ok(m.state().revision?.startsWith('v2:'));assert.equal(f.legacy.inspect().state,'verified');
 assert.deepEqual(m.state().configuredProviderIds,['old']);
 assert.equal((await m.models()!.run('actor','old',[{role:'user',content:'hello'}],()=>{})).status,'completed');
 assert.equal(f.requests[0].auth,'Bearer old-fixture-key');
});
test('CFG06-03 stale revision and cancelled native approval do not modify active snapshot',async t=>{
 const f=fixture(t),m=f.build();
 assert.equal((await m.save(catalog(),[key('p','fixture-a')],null,permit,signal())).status,'ready');
 const old=m.state();f.denyApproval();
 assert.equal((await m.save(catalog(),[],null,permit,signal())).status,'conflict');
 assert.equal((await m.save(catalog('https://other.test/v1'),[],old.revision,permit,signal())).status,'cancelled');
 assert.deepEqual(m.state(),old);
 f.revoke();assert.equal((await m.save(catalog(),[],old.revision,permit,signal())).status,'denied');
 assert.equal(m.models()!.list('actor').length,0);
});

test('AI-MODE-01 personal skips only native prompts; actual probe, save, revision and revocation remain enforced',async t=>{
 const f=fixture(t,false,'personal'),m=f.build();f.denyApproval();
 const phases:string[]=[];
 assert.equal(m.state().approvalMode,'personal');
 assert.equal((await m.save(catalog(),[key('p','fixture-a')],null,permit,signal(),p=>phases.push(p))).status,'ready');
 assert.deepEqual(phases,['persisting']);assert.equal(f.approvals.length,0);
 const state=m.state();phases.length=0;
 const q={providerId:'p',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',expectedRevision:state.revision,credential:{source:'saved'},operation:'test',modelId:'wire-a'};
 assert.deepEqual(await m.probe(q,permit,signal(),p=>phases.push(p)),{status:'ready',operation:'test'});
 assert.deepEqual(phases,['connecting']);assert.equal(f.requests.length,1);
 assert.equal((await m.probe({...q,baseUrl:'https://other.test/v1'},permit,signal())).status,'missing-key');
 assert.equal((await m.save(catalog(),[],null,permit,signal())).status,'conflict');
 f.revoke();assert.equal((await m.probe(q,permit,signal())).status,'denied');
 assert.equal((await m.save(catalog(),[],state.revision,permit,signal())).status,'denied');
 assert.equal(f.requests.length,1);assert.equal(f.approvals.length,0);
});

test('AI-MODE-02 personal is explicit managed development startup only; default and release remain strict',t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-ai-mode-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const marker=join(root,'.weavespace-store-kind.json');
 assert.equal(validateApprovalMode('strict',undefined,false),'strict');
 assert.throws(()=>validateApprovalMode('personal',root,true));
 writeFileSync(marker,JSON.stringify({version:1,kind:'release'}));
 assert.throws(()=>validateApprovalMode('personal',root,true));
 writeFileSync(marker,JSON.stringify({version:1,kind:'development'}));
 assert.equal(validateApprovalMode('personal',root,true),'personal');
 assert.throws(()=>validateApprovalMode('personal',root,false));
 assert.throws(()=>validateApprovalMode('unexpected',root,true));
 assert.equal(parseStartup(['--workspace-store',root,'5197']).mode,'managed');
 assert.deepEqual(parseStartup(['--workspace-store',root,'5197','--ai-approval','personal']),{mode:'managed',storeDir:root,port:5197,aiApprovalMode:'personal'});
 assert.throws(()=>parseStartup([root,'5197','--ai-approval','personal']));
 assert.throws(()=>parseStartup(['--workspace-store',root,'--ai-approval','personal','--ai-approval','strict']));
});

test('AI-MODE-03 mode switch cannot self-approve, remember is verified, strict revokes persisted personal',async t=>{
 const f=fixture(t,false,undefined,true),m=f.build();f.denyMode();
 assert.equal(m.state().approvalMode,'strict');
 assert.equal((await m.changeApprovalMode('personal',true,'strict',permit,signal())).status,'cancelled');
 assert.equal(f.preference.read(),'strict');
 f.allowMode();
 assert.deepEqual(await m.changeApprovalMode('personal',true,'strict',permit,signal()),{status:'ready',mode:'personal',remembered:true});
 assert.equal(f.build().state().approvalMode,'personal');
 assert.equal((await m.changeApprovalMode('strict',false,'strict',permit,signal())).status,'conflict');
 assert.deepEqual(await m.changeApprovalMode('strict',false,'personal',permit,signal()),{status:'ready',mode:'strict',remembered:false});
 assert.equal(f.build().state().approvalMode,'strict');
 assert.deepEqual(await m.changeApprovalMode('personal',false,'strict',permit,signal()),{status:'ready',mode:'personal',remembered:false});
 assert.equal(f.build().state().approvalMode,'strict');
 assert.equal(f.modeApprovals(),3);
 f.revoke();assert.equal((await m.changeApprovalMode('strict',false,'personal',permit,signal())).status,'denied');
});

test('AI-IMAGE-01A approval preview explicitly includes image capability and never includes credentials',async t=>{
 const f=fixture(t),m=f.build();
 const current=catalog().providers[0];
 const next={version:2,providers:[{...current,models:[{...current.models[0],supportsImages:true}]}]};
 assert.equal((await m.save(next,[key('p','fixture-image-secret')],null,permit,signal())).status,'ready');
 assert.equal(f.approvals.length,1);
 const preview=providerSaveApprovalText(f.approvals[0]);
 const parsed=JSON.parse(preview);
 assert.equal(parsed.providers[0].models[0].supportsImages,true);
 assert.ok(!preview.includes('fixture-image-secret'));
});


test('ML02A-M01 management approval shows provider/model settings and confirmed readback; approved generation options reach request',async t=>{
 const f=fixture(t),m=f.build();assert.equal((await m.save(catalog(),[key('p','fixture-a')],null,permit,signal())).status,'ready');
 const old=m.state(),p=old.catalog.providers[0];
 const next={version:2,providers:[{...p,parameterDefaults:{maxOutputTokens:8192,contextWindowTokens:65536},models:[{...p.models[0],parameters:{maxOutputTokens:null,temperature:0}}]}]};
 const r=await m.save(next,[],old.revision,permit,signal());assert.equal(r.status,'ready');
 assert.deepEqual(m.state().catalog,next);assert.deepEqual(f.build().state().catalog,next);assert.deepEqual(m.state().configuredProviderIds,['p']);
 const approved=JSON.parse(providerSaveApprovalText(f.approvals.at(-1)!));assert.deepEqual(approved.providers[0].parameterDefaults,next.providers[0].parameterDefaults);assert.deepEqual(approved.providers[0].models[0].parameters,next.providers[0].models[0].parameters);
 assert.ok(!JSON.stringify(approved).includes('fixture-a'));
 const view=m.state().approvedParameters!;assert.equal(view.length,1);assert.equal(view[0].values.maxOutputTokens,null);assert.equal(view[0].sources.maxOutputTokens,'user-model');assert.equal(view[0].sources.contextWindowTokens,'user-provider');assert.equal(view[0].sources.maxInputChars,'builtin');assert.deepEqual(parseAiApprovedParameterViews(JSON.parse(JSON.stringify(view)),m.state().catalog),view);assert.ok(!JSON.stringify(view).includes('fixture-a'));
 assert.throws(()=>parseAiApprovedParameterViews([{...view[0],profileId:'unapproved'}],m.state().catalog));assert.throws(()=>parseAiApprovedParameterViews([{...view[0],sources:{...view[0].sources,maxOutputTokens:'plugin'}}],m.state().catalog));
 assert.equal((await m.models()!.run('actor','m',[{role:'user',content:'hello'}],()=>{})).status,'completed');
 assert.equal(f.requests.at(-1)?.auth,'Bearer fixture-a');
 // ML03A activates approved sampling options, while explicit null still omits inherited max_tokens.
 const body=f.requests.at(-1)?.body as Record<string,unknown>;assert.equal(body.temperature,0);assert.equal(Object.hasOwn(body,'max_tokens'),false);assert.equal(Object.hasOwn(body,'max_completion_tokens'),false);
});

 test('DIAG02A-04 actual approved provider saves and rejected approval emit only terminal facts',async t=>{
 const r=createDiagnosticRecorder([]),f=fixture(t,false,'strict',false,r.logger),m=f.build();
 const secret='private-canary-key-2401';
 assert.equal((await m.save(catalog(),[key('p',secret)],null,permit,signal())).status,'ready');
 const revision=m.state().revision;
 f.denyApproval();assert.equal((await m.save(catalog(),[],revision,permit,signal())).status,'cancelled');
 assert.equal((await m.save(catalog(),[],null,permit,signal())).status,'conflict');
 assert.equal((await m.save(catalog(),[],revision,()=>false,signal())).status,'denied');
 const rows=r.snapshot();assert.deepEqual(rows.map(x=>[x.event,x.result]),[['CONFIG_APPROVAL','APPROVED'],['CONFIG_SAVE_RESULT','READY'],['CONFIG_APPROVAL','CANCELLED'],['CONFIG_SAVE_RESULT','CANCELLED'],['CONFIG_SAVE_RESULT','CONFLICT'],['CONFIG_SAVE_RESULT','DENIED']]);
 assert.equal(rows[0].operationId,rows[1].operationId);assert.equal(rows[2].operationId,rows[3].operationId);assert.notEqual(rows[0].operationId,rows[2].operationId);
 assert.equal(m.state().revision,revision);assert.ok(!JSON.stringify(rows).includes(secret)&&!JSON.stringify(rows).includes('example.test')&&!JSON.stringify(rows).includes('wire-a'));
 });
