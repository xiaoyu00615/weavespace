// 02A RED: pure metadata and input shape only. No process, native package, Host route or IO grant.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,readFileSync} from 'node:fs';
import {WORKBENCH_PANEL_IDENTITIES,WORKBENCH_CATALOG_PLACEMENTS,WORKBENCH_PAGE_KEY,WORKBENCH_BOTTOM_REGION} from '../../../../packages/contracts/project-workbench-regions.ts';
import {PAGE_REGION_LIMITS} from '../../../../packages/contracts/page-regions.ts';
import {shouldActivatePlugin} from '../../../../apps/shell/src/preferences/workbench-preferences.ts';
import {createPluginRuntime} from '../../../../packages/plugin-runtime/index.ts';

const owner='weavespace.terminal',capability='workspace.bottom-panel';
const manifestUrl=new URL('../../../../plugins/terminal/manifest.json',import.meta.url);
const contractUrl=new URL('../../../../packages/contracts/terminal.ts',import.meta.url);
const proposed={projectId:'fixture-project',profileId:'cmd',operationId:'fixture-operation'};
async function contract(){
  assert.ok(existsSync(contractUrl),'T02A missing terminal contract');
  return import(contractUrl.href);
}
const fixtureManifest={id:'fixture.guard',version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:['workspace.bottom-panel'],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'fixture'}};
const idle={state:'known',pendingApprovals:0,starting:0,running:0,closing:0};

test('T02A-P01 existing bottom region and status contribution are preserved',()=>{
  assert.equal(PAGE_REGION_LIMITS.bottomDock,4);
  assert.ok(WORKBENCH_CATALOG_PLACEMENTS.some(x=>x.pluginId==='weavespace.dock-status'&&x.regionId===WORKBENCH_BOTTOM_REGION));
});
test('T02A-P02 existing default-off helper and DSH policy remain intact',()=>{
  assert.equal(shouldActivatePlugin(owner,false),false);
  assert.equal(shouldActivatePlugin('weavespace.dsh-ai',true),false);
});
test('T02A-P03 existing runtime owner guard cannot be bypassed by force',async()=>{
  const runtime=createPluginRuntime();
  let deactivated=0;
  assert.equal(runtime.register(fixtureManifest,{canDeactivate:()=>false,deactivate(){deactivated++}}).ok,true);
  assert.equal((await runtime.activate(fixtureManifest.id))?.status,'ACTIVE');
  for(const options of [{},{force:true}]){
    const result=await runtime.deactivate(fixtureManifest.id,options);
    assert.equal(result.errorCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
    assert.equal(result.ok,false);
  }
  assert.equal(deactivated,0);
});
test('T02A-R01 stable terminal identity and exactly one bottom placement',()=>{
  assert.deepEqual(WORKBENCH_PANEL_IDENTITIES.terminal,{pluginId:owner,contributionLocalId:'terminal',capability});
  const declarations=WORKBENCH_CATALOG_PLACEMENTS.filter(x=>x.pluginId===owner);
  assert.equal(declarations.length,1);
  assert.deepEqual(declarations[0],{pluginId:owner,contributionLocalId:'terminal',capability,apiVersion:1,pageKey:WORKBENCH_PAGE_KEY,regionId:WORKBENCH_BOTTOM_REGION});
});
test('T02A-R02 presentation-only manifest adds no authority or auto activation events',()=>{
  assert.ok(existsSync(manifestUrl),'T02A missing terminal manifest');
  const m=JSON.parse(readFileSync(manifestUrl,'utf8'));
  assert.equal(m.id,owner);assert.deepEqual(m.provides,[capability]);
  for(const field of ['fileExtensions','requestedPermissions','activationEvents','requires'])assert.deepEqual(m[field],[]);
  assert.equal(typeof m.entrypoints.client,'string');
  assert.equal(m.entrypoints.host,undefined);
});
test('T02A-R03 exact create intent accepts only built-in profile identifiers',async()=>{
  const {decodeTerminalCreateIntent}=await contract();
  for(const profileId of ['cmd','windows-powershell-5.1','powershell-7']){
    const intent={...proposed,profileId};
    assert.deepEqual(decodeTerminalCreateIntent(intent),intent);
  }
  for(const profileId of ['bash','wsl','cmd.exe','C:\\Windows\\System32\\cmd.exe','',null]){
    assert.equal(decodeTerminalCreateIntent({...proposed,profileId}),null);
  }
});
test('T02A-R04 create intent must not accept execution parameters or approval claims',async()=>{
  const {decodeTerminalCreateIntent}=await contract();
  for(const key of ['command','executable','cwd','env','pid','rootToken','approval','approved','capability','args','clientId']){
    assert.equal(decodeTerminalCreateIntent({...proposed,[key]:'fixture'}),null,key);
  }
});
test('T02A-R05 malformed create intent fails closed without coercion',async()=>{
  const {decodeTerminalCreateIntent}=await contract();
  for(const input of [null,[],true,'fixture',{}, {projectId:'fixture'}, {...proposed,projectId:1},
    {...proposed,projectId:' '},{...proposed,operationId:''},{...proposed,operationId:'x'.repeat(257)}]){
    assert.equal(decodeTerminalCreateIntent(input),null);
  }
});
test('T02A-R06 stop guard permits only an explicit known idle snapshot',async()=>{
  const {canDeactivateTerminal}=await contract();
  assert.equal(canDeactivateTerminal(idle),true);
  for(const field of ['pendingApprovals','starting','running','closing']){
    assert.equal(canDeactivateTerminal({...idle,[field]:1}),false);
    assert.equal(canDeactivateTerminal({...idle,[field]:-1}),false);
    assert.equal(canDeactivateTerminal({...idle,[field]:'0'}),false);
  }
  for(const value of [null,{}, {...idle,state:'unknown'}, {...idle,running:undefined}, {...idle,running:NaN}]){
    assert.equal(canDeactivateTerminal(value),false);
  }
});
test('T02A-R07 syntax acceptance is not execution admission',async()=>{
  const {TERMINAL_EXECUTION_DEFAULT,decodeTerminalCreateIntent}=await contract();
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
  assert.ok(decodeTerminalCreateIntent(proposed));
  assert.equal(TERMINAL_EXECUTION_DEFAULT,false);
});

test('T02A-V01 exact plain data only; no accessors, symbols or hidden keys',async()=>{
  const {decodeTerminalCreateIntent,canDeactivateTerminal}=await contract();
  let getterCalls=0;
  const accessor={...proposed,get projectId(){getterCalls++;return 'fixture-project'}};
  const hidden=Object.defineProperty({...proposed},'approved',{value:true});
  const symbol={...proposed,[Symbol('extra')]:true};
  const inherited=Object.assign(Object.create({approved:true}),proposed);
  for(const input of [accessor,hidden,symbol,inherited,{...proposed,projectId:'a/b'},{...proposed,projectId:'C:\\fake'},{...proposed,projectId:'x'.repeat(129)},{...proposed,operationId:'x\n'},{...proposed,operationId:' x'}]){
    assert.equal(decodeTerminalCreateIntent(input),null);
  }
  assert.equal(getterCalls,0);
  assert.deepEqual(decodeTerminalCreateIntent(Object.assign(Object.create(null),proposed)),proposed);
  assert.ok(Object.isFrozen(decodeTerminalCreateIntent(proposed)));
  assert.equal(canDeactivateTerminal({...idle,extra:true}),false);
  assert.equal(canDeactivateTerminal({...idle,get running(){getterCalls++;return 0}}),false);
  assert.equal(getterCalls,0);
});
test('T02A-V02 real presentation-only module can register without runtime auto-start or Host authority',async()=>{
  const {validateManifest}=await import('../../../../packages/plugin-runtime/index.ts');
  const m=JSON.parse(readFileSync(manifestUrl,'utf8'));
  assert.deepEqual(validateManifest(m),[]);
  // T6-1: the real module renders a React iframe shell, so Node cannot import TSX/CSS.
  // Verify its source contract here and exercise registry behavior with a same-shape panel.
  const clientSource=readFileSync(new URL('../../../../plugins/terminal/client.tsx',import.meta.url),'utf8');
  assert.match(clientSource,/export function createTerminalClientModule\s*\(\):\s*PluginModule/);
  assert.match(clientSource,/workspace\.bottom-panel/);
  assert.match(clientSource,/render:\s*\(\s*input\s*\)\s*=>\s*<TerminalFrame\s+activeProjectId=\{input\.activeProjectId\}\s*\/>/);
  assert.deepEqual([...clientSource.matchAll(/\binput\.([A-Za-z0-9_]+)/g)].map((match) => match[1]), ['activeProjectId'],
    'terminal contribution may only forward the activeProjectId hint');
  assert.doesNotMatch(clientSource,/\bfetch\s*\(|node:child_process|node-pty|WebSocket|localStorage|postMessage/);
  const runtime=createPluginRuntime();
  const panel={id:'terminal',title:'终端',order:10,apiVersion:1,
    placements:[{pageKey:WORKBENCH_PAGE_KEY,regionId:WORKBENCH_BOTTOM_REGION}],render:()=>({shell:'terminal-frame'})};
  const module={capabilities:{[capability]:panel}};
  assert.deepEqual(Object.keys(module),['capabilities']);
  assert.deepEqual(Object.keys(module.capabilities),[capability]);
  assert.equal(runtime.register(m,module).ok,true);
  assert.notEqual(runtime.status(owner)?.status,'ACTIVE');
  assert.equal(runtime.resolveCapability(capability).ok,false);
  assert.equal((await runtime.activate(owner))?.status,'ACTIVE');
  const p=runtime.resolveCapability(capability);
  assert.equal(p.ok,true);
  assert.equal(p.value.id,'terminal');
  assert.deepEqual(p.value.placements,[{pageKey:WORKBENCH_PAGE_KEY,regionId:WORKBENCH_BOTTOM_REGION}]);
  assert.deepEqual(p.value.render({visiblePaneCount:1}),{shell:'terminal-frame'});
  assert.equal((await runtime.deactivate(owner)).ok,true);
});
