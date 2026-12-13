import assert from 'node:assert/strict';
import test from 'node:test';
import {legacyAiTurnHistory,parseAiTurnHistory} from '../../packages/contracts/ai-turn-view.ts';
import {createProjectChatRuntime} from '../../packages/ai/project-chat-runtime.ts';
import {summarizeSessionUsage} from '../../packages/contracts/ai-session-usage.ts';
import {AI_CONTEXT_MAX_BYTES,AI_CONTEXT_MAX_DRAFT_BYTES,AI_CONTEXT_MAX_MESSAGES,selectAiContext} from '../../packages/contracts/ai-context-selection.ts';

const model={profileId:'provider.main',label:'Primary Model',wireModel:'model-main'};
const at='2026-12-13T00:00:00.000Z';
const uuid=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function history(specs:readonly Record<string,unknown>[]=[]){
 let revision=0;
 const turns=specs.map((spec,index)=>{
  const legacy=spec.legacy===true;
  const status=(spec.status??(legacy?'legacy':'completed')) as string;
  const turnId=legacy?null:uuid(index+1);
  const userContent=typeof spec.userContent==='string'?spec.userContent:'Q'+index;
  const user:any=legacy
   ?{revision:++revision,role:'user',content:userContent,chars:Array.from(userContent).length,metadataState:'missing'}
   :{revision:++revision,role:'user',content:userContent,chars:Array.from(userContent).length,metadataState:'recorded',at,displayName:'你',model,turnId};
  const row:any={turnId,status,user};
  if(!legacy&&!['failed','cancelled','unconfirmed'].includes(status)){
   const assistantContent='A'+index;
   row.assistant={revision:++revision,role:'assistant',content:assistantContent,chars:Array.from(assistantContent).length,metadataState:'recorded',at,model,turnId};
  }
  if(!legacy&&spec.metricsState==='recorded'||!legacy&&Object.hasOwn(spec,'usage')){
   row.metrics={version:1,startedAt:at,endedAt:at,elapsedMs:100,firstVisibleMs:20,usage:Object.hasOwn(spec,'usage')?spec.usage:null};
   row.metricsState='recorded';
  }else if(typeof spec.metricsState==='string')row.metricsState=spec.metricsState;
  return row;
 });
 return parseAiTurnHistory({revision,turns});
}

test('AIUX07-U01 sums provider-reported input/output/total independently across all turns',()=>{
 const h=history([{usage:{inputTokens:10,outputTokens:20,totalTokens:30}},{usage:{inputTokens:3,outputTokens:4,totalTokens:7}}]);
 assert.deepEqual(summarizeSessionUsage(h),{status:'complete',totalTurns:2,reportedTurns:2,unreportedTurns:0,invalidTurns:0,unavailableTurns:0,inputTokens:13,outputTokens:24,totalTokens:37});
});

test('AIUX07-U02 preserves an explicitly reported zero instead of treating it as missing',()=>{
 const h=history([{usage:{inputTokens:0,outputTokens:0,totalTokens:0}}]);
 const summary=summarizeSessionUsage(h);
 assert.equal(summary.status,'complete');
 assert.equal(summary.inputTokens,0);
 assert.equal(summary.outputTokens,0);
 assert.equal(summary.totalTokens,0);
});

test('AIUX07-U03 mixed reported and unreported turns are partial and disclose coverage',()=>{
 const h=history([{usage:{inputTokens:8,outputTokens:5,totalTokens:13}},{metricsState:'recorded',usage:null}]);
 const summary=summarizeSessionUsage(h);
 assert.equal(summary.status,'partial');
 assert.equal(summary.totalTurns,2);
 assert.equal(summary.reportedTurns,1);
 assert.equal(summary.unreportedTurns,1);
 assert.equal(summary.totalTokens,13);
});

test('AIUX07-U04 invalid and unavailable sidecars remain distinct',()=>{
 const h=history([{metricsState:'invalid'},{metricsState:'unavailable'}]);
 const summary=summarizeSessionUsage(h);
 assert.equal(summary.status,'unavailable');
 assert.equal(summary.invalidTurns,1);
 assert.equal(summary.unavailableTurns,1);
 assert.equal(summary.reportedTurns,0);
 assert.equal(summary.totalTokens,null);
});

test('AIUX07-U05 all missing or legacy usage is unreported, never fabricated zero',()=>{
 const h=history([{legacy:true},{metricsState:'missing'}]);
 const summary=summarizeSessionUsage(h);
 assert.equal(summary.status,'unreported');
 assert.equal(summary.totalTurns,2);
 assert.equal(summary.unreportedTurns,2);
 assert.equal(summary.inputTokens,null);
 assert.equal(summary.outputTokens,null);
 assert.equal(summary.totalTokens,null);
});

test('AIUX07-U06 empty history has no usage rather than a zero-token total',()=>{
 const summary=summarizeSessionUsage(history());
 assert.deepEqual(summary,{status:'empty',totalTurns:0,reportedTurns:0,unreportedTurns:0,invalidTurns:0,unavailableTurns:0,inputTokens:null,outputTokens:null,totalTokens:null});
});

test('AIUX07-U07 unsafe cumulative integer overflow fails closed',()=>{
 const h=history([
  {usage:{inputTokens:Number.MAX_SAFE_INTEGER,outputTokens:0,totalTokens:0}},
  {usage:{inputTokens:1,outputTokens:0,totalTokens:0}}
 ]);
 const summary=summarizeSessionUsage(h);
 assert.equal(summary.status,'invalid');
 assert.equal(summary.inputTokens,null);
 assert.equal(summary.outputTokens,null);
 assert.equal(summary.totalTokens,null);
});

test('AIUX07-U08 repeated projection of the same history is deterministic and does not double count',()=>{
 const h=history([{usage:{inputTokens:4,outputTokens:6,totalTokens:10}}]);
 assert.deepEqual(summarizeSessionUsage(h),summarizeSessionUsage(h));
 assert.equal(summarizeSessionUsage(h).totalTokens,10);
});

test('AIUX07-U09 malformed turn history is rejected instead of silently becoming an empty session',()=>{
 assert.throws(()=>summarizeSessionUsage({revision:0,turns:[{}]} as any));
});

test('AIUX07-U10 legacy user and assistant messages count as one unreported conversation turn',()=>{
 const old=legacyAiTurnHistory([{role:'user',content:'old question'},{role:'assistant',content:'old answer'}]);
 const summary=summarizeSessionUsage(old);
 assert.equal(summary.status,'unreported');
 assert.equal(summary.totalTurns,1);
 assert.equal(summary.unreportedTurns,1);
 assert.equal(summary.inputTokens,null);
 assert.equal(summary.totalTokens,null);
});

test('AIUX07-C01 context preview reserves the current prompt and preserves chronological message order',()=>{
 const source=[{role:'user' as const,content:'旧问题'},{role:'assistant' as const,content:'旧回答'},{role:'user' as const,content:'最近问题'}];
 const selected=selectAiContext(source,'当前草稿');
 assert.deepEqual(selected.messages,[...source,{role:'user',content:'当前草稿'}]);
 assert.equal(selected.preview.historyMessagesAvailable,3);
 assert.equal(selected.preview.includedHistoryMessages,3);
 assert.equal(selected.preview.omittedHistoryMessages,0);
 assert.equal(selected.preview.draftIncluded,true);
 assert.equal(selected.preview.selectedMessages,4);
 assert.equal(selected.preview.remainingMessages,AI_CONTEXT_MAX_MESSAGES-4);
});

test('AIUX07-C02 message cap keeps the newest 127 history messages plus the draft',()=>{
 const source=Array.from({length:130},(_,i)=>({role:i%2?'assistant' as const:'user' as const,content:'m'+i}));
 const selected=selectAiContext(source,'draft');
 assert.equal(selected.messages.length,AI_CONTEXT_MAX_MESSAGES);
 assert.equal(selected.preview.includedHistoryMessages,127);
 assert.equal(selected.preview.omittedHistoryMessages,3);
 assert.equal(selected.messages[0].content,'m3');
 assert.equal(selected.messages.at(-1)?.content,'draft');
});

test('AIUX07-C03 byte cap truncates older history and reports exact UTF-8 budget',()=>{
 const source=[
  {role:'user' as const,content:'a'.repeat(100_000)},
  {role:'assistant' as const,content:'b'.repeat(100_000)},
  {role:'user' as const,content:'c'.repeat(100_000)}
 ];
 const selected=selectAiContext(source,'x');
 assert.deepEqual(selected.messages.map(m=>m.content),['b'.repeat(100_000),'c'.repeat(100_000),'x']);
 assert.equal(selected.preview.includedHistoryMessages,2);
 assert.equal(selected.preview.omittedHistoryMessages,1);
 assert.equal(selected.preview.historyBytes,200_000);
 assert.equal(selected.preview.draftBytes,1);
 assert.equal(selected.preview.totalBytes,200_001);
 assert.equal(selected.preview.remainingBytes,AI_CONTEXT_MAX_BYTES-200_001);
});

test('AIUX07-C04 UTF-8 byte accounting handles CJK, emoji and combining characters',()=>{
 const source=[{role:'user' as const,content:'中'},{role:'assistant' as const,content:'😀'},{role:'user' as const,content:'e\u0301'}];
 const selected=selectAiContext(source,'草');
 assert.equal(selected.preview.historyBytes,10);
 assert.equal(selected.preview.draftBytes,3);
 assert.equal(selected.preview.totalBytes,13);
});

test('AIUX07-C05 empty draft is not emitted as a real user message but reserves one prompt slot',()=>{
 const source=[{role:'user' as const,content:'已有消息'}];
 const selected=selectAiContext(source,'');
 assert.deepEqual(selected.messages,source);
 assert.equal(selected.preview.draftIncluded,false);
 assert.equal(selected.preview.draftBytes,0);
 assert.equal(selected.preview.selectedMessages,2);
});

test('AIUX07-C06 draft cannot exceed the existing 64 KiB user-message limit',()=>{
 assert.equal(AI_CONTEXT_MAX_DRAFT_BYTES,64*1024);
 assert.throws(()=>selectAiContext([],'x'.repeat(65*1024)),RangeError);
});

test('AIUX07-C07 context constants remain identical to the Host runtime limits',()=>{
 assert.equal(AI_CONTEXT_MAX_MESSAGES,128);
 assert.equal(AI_CONTEXT_MAX_BYTES,256*1024);
});

test('AIUX07-C08 an individual history message beyond the context byte ceiling is rejected',()=>{
 assert.throws(()=>selectAiContext([{role:'user',content:'x'.repeat(AI_CONTEXT_MAX_BYTES+1)}],'draft'),RangeError);
});


test('AIUX07-C09 actual Host send payload is produced by the same shared selector as the preview',async()=>{
 const source=[
  {role:'user' as const,content:'older prompt'},
  {role:'assistant' as const,content:'older answer'},
  {role:'user' as const,content:'recent prompt'},
  {role:'assistant' as const,content:'recent answer'}
 ];
 let sent:readonly {role:'user'|'assistant';content:string}[]=[];
 let writes=0;
 const runtime=createProjectChatRuntime({
  actorId:'test-actor',
  sessions:{
   read:async()=>({status:'ready',head:'head-0',messages:source}),
   append:async()=>{writes++;return {status:'committed',revision:writes,digest:'digest-'+writes};}
  },
  models:{
   run:async(_actor:string,_profile:string,messages:readonly {role:'user'|'assistant';content:string}[],emit:(event:any)=>void)=>{
    sent=messages;emit({type:'started',runId:'run-1'});return {status:'completed',runId:'run-1',text:'model response'};
   },
   cancel:()=>false
  }
 } as any);
 const result=await runtime.send({projectId:'project',projectDataId:uuid(900),sessionId:uuid(901)},'provider.main','current draft',()=>{},new AbortController().signal);
 assert.equal(result.status,'completed');
 assert.deepEqual(sent,selectAiContext(source,'current draft').messages);
 assert.equal(writes,2);
});
