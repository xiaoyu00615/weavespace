import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseAiTurnHistory,legacyAiTurnHistory} from '../../packages/contracts/ai-turn-view.ts';
import {buildConversationRows,formatMetricCount,formatMetricDuration} from '../../plugins/ai-chat/conversation-view.ts';
const id='aaaaaaaa-bbbb-4ccc-8ddd-000000000001',at='2026-12-13T01:00:00.000Z';
const model={profileId:'model-a',label:'Usage model',wireModel:'wire-a'};
const metrics={version:1,startedAt:at,endedAt:'2026-12-13T01:00:02.400Z',elapsedMs:2400,firstVisibleMs:320,usage:{inputTokens:1024,outputTokens:856,totalTokens:1880}};
const user={revision:1,role:'user',content:'你好',chars:2,metadataState:'recorded',turnId:id,at,model,displayName:'你'};
const assistant={revision:2,role:'assistant',content:'回复😀',chars:3,metadataState:'recorded',turnId:id,at,model};
test('AIUX06B-01 strict turn projection preserves recorded usage and state through conversation rows',()=>{
 const history=parseAiTurnHistory({revision:2,turns:[{turnId:id,status:'completed',user,assistant,metrics,metricsState:'recorded'}]});
 const [row]=buildConversationRows(history);
 assert.equal(row.status,'completed');assert.deepEqual(row.metrics,metrics);assert.equal(row.metricsState,'recorded');
 assert.equal(row.user?.chars,2);assert.equal(row.assistant?.chars,3);
});
test('AIUX06B-02 provider usage zero is displayed as real zero, not missing',()=>{
 const zero={...metrics,usage:{inputTokens:0,outputTokens:0,totalTokens:0}};
 const h=parseAiTurnHistory({revision:2,turns:[{turnId:id,status:'completed',user,assistant,metrics:zero,metricsState:'recorded'}]});
 const [row]=buildConversationRows(h);assert.deepEqual(row.metrics?.usage,{inputTokens:0,outputTokens:0,totalTokens:0});
});
test('AIUX06B-03 timing remains visible when provider does not report token usage',()=>{
 const timing={...metrics,usage:null};
 const h=parseAiTurnHistory({revision:2,turns:[{turnId:id,status:'completed',user,assistant,metrics:timing,metricsState:'recorded'}]});
 const [row]=buildConversationRows(h);assert.equal(row.metrics?.elapsedMs,2400);assert.equal(row.metrics?.usage,null);
});
test('AIUX06B-04 failed and cancelled turns retain timing without fabricated usage',()=>{
 const h=parseAiTurnHistory({revision:2,turns:[
  {turnId:id,status:'failed',user,metrics:{...metrics,usage:null},metricsState:'recorded'},
  {turnId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000002',status:'cancelled',user:{...user,revision:2,turnId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000002'},metrics:{...metrics,usage:null},metricsState:'recorded'}
 ]});
 const rows=buildConversationRows(h);assert.deepEqual(rows.map(r=>r.status),['failed','cancelled']);
 assert.ok(rows.every(r=>r.metrics&&r.metrics.usage===null));
});
test('AIUX06B-05 missing, invalid and unavailable metrics states remain distinct',()=>{
 const h=parseAiTurnHistory({revision:3,turns:[
  {turnId:id,status:'failed',user,metricsState:'missing'},
  {turnId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000002',status:'failed',user:{...user,revision:2,turnId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000002'},metricsState:'invalid'},
  {turnId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000003',status:'failed',user:{...user,revision:3,turnId:'aaaaaaaa-bbbb-4ccc-8ddd-000000000003'},metricsState:'unavailable'}
 ]});
 assert.deepEqual(buildConversationRows(h).map(r=>r.metricsState),['missing','invalid','unavailable']);
});
test('AIUX06B-06 malformed or contradictory metrics state fails closed',()=>{
 assert.throws(()=>parseAiTurnHistory({revision:1,turns:[{turnId:id,status:'failed',user,metricsState:'recorded'}]}));
 assert.throws(()=>parseAiTurnHistory({revision:2,turns:[{turnId:id,status:'completed',user,assistant,metrics,metricsState:'invalid'}]}));
 assert.throws(()=>parseAiTurnHistory({revision:1,turns:[{turnId:id,status:'failed',user,metricsState:'invented'}]}));
});
test('AIUX06B-07 legacy sessions and in-flight deltas never fabricate usage or timestamps',()=>{
 const old=legacyAiTurnHistory([{role:'user',content:'old'},{role:'assistant',content:'old reply'}]);
 assert.ok(buildConversationRows(old).every(r=>r.metrics===undefined&&r.status==='legacy'));
 const current=parseAiTurnHistory({revision:1,turns:[{turnId:id,status:'failed',user}]});
 const row=buildConversationRows(current)[0];assert.equal(row.metrics,undefined);
});
test('AIUX06B-08 token counts and elapsed durations use compact locale-safe formatting',()=>{
 assert.equal(formatMetricCount(1024000),'1,024,000');
 assert.equal(formatMetricDuration(0),'0 ms');
 assert.equal(formatMetricDuration(999),'999 ms');
 assert.equal(formatMetricDuration(1000),'1 秒');
 assert.equal(formatMetricDuration(2400),'2.4 秒');
});
