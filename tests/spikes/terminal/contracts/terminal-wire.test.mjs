import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  TERMINAL_BUFFER_BYTES, TERMINAL_INPUT_BYTES, TERMINAL_OUTPUT_BYTES,
  TERMINAL_APPROVAL_TTL_MS, TERMINAL_SHUTDOWN_MS, TERMINAL_UI_LIMITS,
  TERMINAL_PROFILES, TERMINAL_ERROR_MESSAGES,
  decodeTerminalWriteRequest, decodeTerminalResizeRequest,
  decodeTerminalAddressRequest, decodeTerminalCloseRequest, decodeTerminalCreateIntent,
  terminalErrorMessage
} from '../../../../packages/contracts/terminal.ts';

const loadWire=()=>import('../../../../plugins/terminal/host/terminal-wire.ts');

test('T62-W01 frozen T6-2 constants match PRE values',()=>{
  assert.deepEqual(TERMINAL_UI_LIMITS,{maxActive:8,maxRecords:64});
  assert.equal(TERMINAL_BUFFER_BYTES,65536);
  assert.equal(TERMINAL_INPUT_BYTES,4096);
  assert.equal(TERMINAL_OUTPUT_BYTES,131072);
  assert.equal(TERMINAL_APPROVAL_TTL_MS,60000);
  assert.equal(TERMINAL_SHUTDOWN_MS,15000);
  assert.deepEqual(TERMINAL_PROFILES,[
    {profileId:'cmd',label:'CMD'},
    {profileId:'windows-powershell-5.1',label:'Windows PowerShell 5.1'}
  ]);
  assert.equal(Object.isFrozen(TERMINAL_PROFILES),true);
  assert.equal(Object.isFrozen(TERMINAL_ERROR_MESSAGES),true);
});

test('T62-W02 request decoders are exact and never invoke getters',()=>{
  let reads=0;
  const goodAddress={sessionId:'session-1',generation:1};
  assert.deepEqual(decodeTerminalAddressRequest(goodAddress),goodAddress);
  for(const bad of [null,[],{sessionId:'session-1'},{sessionId:'session-1',generation:0},
    {sessionId:'session-1',generation:1.5},{sessionId:'bad/id',generation:1},
    {sessionId:'x'.repeat(257),generation:1},{sessionId:'s',generation:1,extra:true},
    {sessionId:'s',generation:1,get evil(){reads++;return 1;}}]){
    assert.equal(decodeTerminalAddressRequest(bad),null);
  }
  assert.equal(reads,0);
  assert.deepEqual(decodeTerminalCloseRequest({sessionId:'session-1'}),{sessionId:'session-1'});
  for(const bad of [null,{}, {sessionId:'session-1',generation:1}, {sessionId:''}])assert.equal(decodeTerminalCloseRequest(bad),null);
  assert.deepEqual(decodeTerminalWriteRequest({sessionId:'s',generation:2,text:'echo ok\r'}),{sessionId:'s',generation:2,text:'echo ok\r'});
  for(const bad of [{sessionId:'s',generation:2,text:''},{sessionId:'s',generation:2,text:'x'.repeat(4097)},
    {sessionId:'s',generation:2,text:'中'.repeat(1366)},
    {sessionId:'s',generation:2,text:'echo',extra:1}])assert.equal(decodeTerminalWriteRequest(bad),null);
  assert.equal(decodeTerminalWriteRequest({sessionId:'s',generation:2,text:'x'.repeat(4096)})?.text.length,4096);
  assert.deepEqual(decodeTerminalResizeRequest({sessionId:'s',generation:2,cols:101,rows:37}),{sessionId:'s',generation:2,cols:101,rows:37});
  for(const [cols,rows] of [[1,24],[501,24],[80,1],[80,201],[80.5,24],['80',24]])assert.equal(decodeTerminalResizeRequest({sessionId:'s',generation:2,cols,rows}),null);
  assert.equal(decodeTerminalCreateIntent({projectId:'p',profileId:'powershell-7',operationId:'op'})?.profileId,'powershell-7');
});

test('T62-W03 action decoder rejects PS7, extra fields, malformed empty bodies',async()=>{
  const {decodeTerminalAction}=await loadWire();
  for(const action of ['status','projects','sessions'])assert.deepEqual(decodeTerminalAction(action,{}),{ok:true,value:{}});
  for(const action of ['status','projects','sessions'])assert.equal(decodeTerminalAction(action,{extra:true}).ok,false);
  assert.deepEqual(decodeTerminalAction('create',{projectId:'p',profileId:'cmd',operationId:'op'}),{ok:true,value:{projectId:'p',profileId:'cmd',operationId:'op'}});
  assert.equal(decodeTerminalAction('create',{projectId:'p',profileId:'powershell-7',operationId:'op'}).ok,false);
  assert.equal(decodeTerminalAction('unknown',{}).ok,false);
  assert.equal(decodeTerminalAction('attach',{sessionId:'s',generation:1}).ok,true);
  assert.equal(decodeTerminalAction('interrupt',{sessionId:'s',generation:1}).ok,true);
  assert.equal(decodeTerminalAction('close',{sessionId:'s'}).ok,true);
});

test('T62-W04 fixed error replies, HTTP mapping and messages never contain raw input',async()=>{
  const {terminalOk,terminalFail,terminalHttpStatus}=await loadWire();
  assert.deepEqual(terminalOk({value:1}),{status:'ok',value:1});
  assert.deepEqual(terminalFail('ERR_TERMINAL_BUSY'),{status:'error',errorCode:'ERR_TERMINAL_BUSY'});
  assert.equal(terminalHttpStatus('ERR_TERMINAL_FORBIDDEN'),403);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_INVALID'),400);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_NOT_FOUND'),404);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_NOT_RUNNING'),409);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_PROJECT_UNAVAILABLE'),403);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_CONFLICT'),409);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_CAPACITY'),409);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_BUSY'),409);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_UNAVAILABLE'),503);
  assert.equal(terminalHttpStatus('ERR_TERMINAL_DISABLED'),404);
  assert.equal(terminalErrorMessage('ERR_TERMINAL_DISABLED'),'终端服务未启用');
  assert.equal(terminalErrorMessage('ERR_TERMINAL_BUSY'),'已有待确认的终端请求，请先完成本机确认');
  assert.equal(terminalErrorMessage('ERR_TERMINAL_SETTINGS_SAVE_FAILED'),'终端设置无法保存，请稍后重试');
  assert.equal(terminalHttpStatus('ERR_TERMINAL_SETTINGS_SAVE_FAILED'),503);
  assert.equal(terminalErrorMessage('not-a-code'),'操作未完成，请稍后重试');
});

test('T72-W01 settings actions decode exact four-field requests only',async()=>{
  const {decodeTerminalAction,terminalFail}=await loadWire();
  assert.deepEqual(decodeTerminalAction('settings',{}),{ok:true,value:{}});
  for(const bad of [{extra:true},{settings:true},null,[]])assert.equal(decodeTerminalAction('settings',bad).ok,false);
  const good={defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false};
  assert.deepEqual(decodeTerminalAction('settings-save',good),{ok:true,value:good});
  assert.deepEqual(decodeTerminalAction('settings-save',{...good,defaultProfileId:'windows-powershell-5.1',followActiveProject:false,fontSize:20,cursorBlink:true}),
    {ok:true,value:{defaultProfileId:'windows-powershell-5.1',followActiveProject:false,fontSize:20,cursorBlink:true}});
  for(const bad of [{}, {...good,extra:true},{...good,fontSize:11},{...good,fontSize:21},{...good,fontSize:13.5},
    {...good,defaultProfileId:'powershell-7'},{...good,followActiveProject:'true'},{...good,cursorBlink:0}]){
    assert.deepEqual(decodeTerminalAction('settings-save',bad),{ok:false,errorCode:'ERR_TERMINAL_INVALID'});
  }
  assert.deepEqual(terminalFail('ERR_TERMINAL_SETTINGS_SAVE_FAILED'),{status:'error',errorCode:'ERR_TERMINAL_SETTINGS_SAVE_FAILED'});
});
