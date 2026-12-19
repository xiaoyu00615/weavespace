// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual CapabilityProvider, PluginPanel and SideDock / Chrome CDP; test-only lifecycle owner',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
let ws,seq=0,exit=2;
const pending=new Map();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){
 return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<60;i++){try{if(await ev(expr))return;}catch{}await delay(100);}throw Error('Precondition timed out: '+expr);}
async function click(sel){const ok=await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()');assert.equal(ok,true,'visible click target '+sel);}
async function nativeClick(sel){
 await wait("!!document.querySelector("+JSON.stringify(sel)+")&&!document.querySelector("+JSON.stringify(sel)+").disabled");
 await ev("document.querySelector("+JSON.stringify(sel)+").scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'})");
 const probe="(()=>{const e=document.querySelector("+JSON.stringify(sel)+");if(!e||e.disabled)return null;const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);return h&&e.contains(h)&&r.width>0&&r.height>0?{x,y}:null})()";
 await wait(probe);const point=await ev(probe);assert.ok(point,'native pointer hit target '+sel);
 await send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',clickCount:1});
 await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',clickCount:1});
}
async function reloadCatalog(){
 const origin=await ev('performance.timeOrigin');
 await send('Page.reload',{ignoreCache:true});
 await wait("performance.timeOrigin!=="+JSON.stringify(origin)+"&&document.readyState==='complete'&&document.querySelector('[data-lifecycle-ready]')?.dataset.lifecycleReady==='true'");
}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'lifecycle-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
const button='[data-plugin="review.lifecycle"]';
const tab='.ws-side-dock [role=tab][aria-label="Lifecycle"]';
const exists=sel=>"!!document.querySelector("+JSON.stringify(sel)+")";
const status=(s)=>"document.querySelector("+JSON.stringify(button)+")?.closest('.plugin-manager__card, .plugin-manager__detail-header')?.querySelector('.plugin-manager__status')?.textContent.includes("+JSON.stringify(s)+")";
const disabled=()=>ev("document.querySelector("+JSON.stringify(button)+").disabled");
const outcome=(s)=>"document.querySelector('#outcome')?.textContent==="+JSON.stringify(s);
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
 await send('Runtime.enable');await send('Page.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("document.querySelector('[data-lifecycle-ready]')?.dataset.lifecycleReady==='true'");
 await test('T02BA-terminal-UI-enable-reload-disable',async()=>{
   const select='[data-plugin-select="weavespace.terminal"]',toggle='[data-plugin="weavespace.terminal"]';
   const keys=['ws:preferences:v1:plugin-extensions','ws:preferences:v1:bottom-dock','ws:preferences:v1:plugin-catalog-view'];
   const [prefKey]=keys;
   const terminalTab='.ws-dock [role=tab][id$="-tab-weavespace.terminal:terminal"]';
   const active=v=>"document.querySelector("+JSON.stringify(toggle)+")?.dataset.active==="+JSON.stringify(v);
   const saved=v=>"JSON.parse(localStorage.getItem("+JSON.stringify(prefKey)+")||'{}').overrides?.['weavespace.terminal']==="+v;
   const prior=await ev("("+JSON.stringify(keys)+").map(k=>localStorage.getItem(k))");
   const hit=async sel=>{
     try{await nativeClick(sel);}
     catch(e){
       const facts=await ev("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");if(!e)return {missing:true};const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,h=document.elementFromPoint(x,y);return {rect:{x:r.x,y:r.y,w:r.width,h:r.height},viewport:{w:innerWidth,h:innerHeight},disabled:e.disabled??null,hit:h?{tag:h.tagName,id:h.id,cls:String(h.className)}:null,scroll:{x:scrollX,y:scrollY}}})()");
       report.snapshots.push({case:'T02BA-hit-failure',selector:sel,...facts});await shot('terminal-hit-failure');throw e;
     }
   };
   const catalog=async fresh=>{
     await click(fresh?'#terminal-frame':'#terminal-catalog');
     await wait(exists('[data-plugin-view="list"]'));
     if(await ev("document.querySelector('[data-plugin-view=\"list\"]').getAttribute('aria-pressed')!=='true'"))await hit('[data-plugin-view="list"]');
     await wait(exists(select));await hit(select);await wait(exists(toggle));
   };
   const dock=async()=>{
     await click('#terminal-dock');await wait(exists('.ws-dock__toggle'));
     if(await ev("document.querySelector('.ws-dock__toggle').getAttribute('aria-expanded')==='false'"))await hit('.ws-dock__toggle');
     await wait(exists('.ws-dock__tabs'));
   };
   try{
     await catalog(true);await wait(active('false'));
     await dock();assert.equal(await ev(exists(terminalTab)),false);
     await catalog(false);await hit(toggle);await wait(active('true'));await wait(saved(true));
     await dock();await wait(exists(terminalTab));await hit(terminalTab);
     await wait("document.querySelector('.ws-dock [role=tabpanel]:not([hidden])')?.textContent.includes('终端执行功能尚未开放')");
     await shot('terminal-inert-enabled');
     await reloadCatalog();await catalog(true);await wait(active('true'));
     await dock();await wait(exists(terminalTab));
     assert.equal(await ev("document.querySelector("+JSON.stringify(terminalTab)+")?.getAttribute('aria-selected')"),'true');
     await catalog(false);await hit(toggle);await wait(active('false'));await wait(saved(false));
     await dock();assert.equal(await ev(exists(terminalTab)),false);
     await reloadCatalog();await catalog(true);await wait(active('false'));
     await dock();assert.equal(await ev(exists(terminalTab)),false);
   }finally{
     await ev("(()=>{const k="+JSON.stringify(keys)+",v="+JSON.stringify(prior)+";k.forEach((x,i)=>v[i]===null?localStorage.removeItem(x):localStorage.setItem(x,v[i]));})()");
     await reloadCatalog();
   }
 });
 await test('A01-direct-registration-and-activation-publish',async()=>{
   assert.equal(await ev(exists(button)),false);
   await click('#register');await wait(exists('[data-plugin-select="review.lifecycle"]'));await click('[data-plugin-select="review.lifecycle"]');await wait(status('未启用'));
   await click('#direct-start');await wait(status('启用中'));
   assert.equal(await disabled(),true);assert.equal(await ev(exists(tab)),false);
   await shot('activating');
   await click('#release-start');await wait(status('已启用'));await wait(exists(tab));await wait(outcome('ok'));
   assert.equal(await disabled(),false);
 });
 await test('A02-busy-owner-survives-view-collapse-and-direct-stop',async()=>{
   await click('.ws-side-dock__toggle');await click(tab);await wait(exists('[data-lifecycle-view]'));
   await click('.ws-side-dock__toggle');await wait("!document.querySelector('[data-lifecycle-view]')");
   await click('#direct-stop');await wait(outcome('ERR_PLUGIN_DEACTIVATE_BLOCKED'));
   assert.equal(await ev(status('已启用')),true);assert.equal(await ev(exists(tab)),true);
   await click('#stop-count');assert.equal(await ev("document.querySelector('#stop-count').textContent"),'0');
   await click('.ws-side-dock__toggle');await click(tab);await wait(exists('[data-lifecycle-view]'));
 });
 await test('A03-direct-stop-intermediate-state-and-view-withdrawal',async()=>{
   await click('#allow');await click('#direct-stop');await wait(status('停用中'));
   assert.equal(await disabled(),true);await wait("!document.querySelector('[data-lifecycle-view]')");
   assert.equal(await ev(exists(tab)),false);
   await shot('deactivating');
   await click('#release-stop');await wait(status('已停用'));await wait(outcome('ok'));
   await click('#stop-count');assert.equal(await ev("document.querySelector('#stop-count').textContent"),'1');
   assert.equal(await disabled(),false);
 });
 await test('A04-existing-plugin-page-toggle-shares-runtime-subscription',async()=>{
   // Catalog now offers two views; previous cases exercise the default card mode.
   await click('[data-plugin-view="list"]');await click('[data-plugin-select="review.lifecycle"]');
   await wait(exists('[aria-label="插件详细介绍"]'));await wait(status('已停用'));
   await click(button);await wait(status('启用中'));assert.equal(await disabled(),true);
   await click('#release-start');await wait(status('已启用'));await wait(exists(tab));assert.equal(await disabled(),false);
 });
 await test('A05-plugin-catalog-view-mode-survives-reload-and-rejects-invalid-state',async()=>{
   const key='ws:preferences:v1:plugin-catalog-view';
   await click('[data-plugin-view="cards"]');
   assert.deepEqual(await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))"),{version:1,viewMode:'cards'});
   await click('[data-plugin-view="list"]');
   assert.deepEqual(await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))"),{version:1,viewMode:'list'});
   await reloadCatalog();
   await wait(exists('[data-plugin-view="list"]'));
   assert.equal(
     await ev("document.querySelector("+JSON.stringify('[data-plugin-view="list"]')+")?.getAttribute('aria-pressed')"),
     'true',
     'saved list mode must restore after a real page reload',
   );

   const invalid=JSON.stringify({version:2,viewMode:'list'});
   await ev("localStorage.setItem("+JSON.stringify(key)+","+JSON.stringify(invalid)+")");
   await reloadCatalog();
   await wait(exists('[data-plugin-view="cards"]'));
   assert.equal(
     await ev("document.querySelector("+JSON.stringify('[data-plugin-view="cards"]')+")?.getAttribute('aria-pressed')"),
     'true',
     'invalid stored preference must safely fall back to cards',
   );
 });
 await test('A06-catalog-category-counts-search-status-and-reset',async()=>{
   const fixture='review.lifecycle';
   const select='[data-plugin-select="'+fixture+'"]';
   const ids=()=>ev("Array.from(document.querySelectorAll('[data-plugin-select]'),e=>e.dataset.pluginSelect)");
   const pressed=sel=>"document.querySelector("+JSON.stringify(sel)+")?.getAttribute('aria-pressed')==='true'";
   await click('#register');await wait(exists(select));
   const all=await ids();
   assert.ok(all.length>1&&all.includes(fixture));
   assert.equal(new Set(all).size,all.length,'each plugin occurs once');
   const counts=await ev("Array.from(document.querySelectorAll('[data-plugin-category]'),e=>({id:e.dataset.pluginCategory,count:Number(e.querySelector('.plugin-manager__category-count').textContent)}))");
   assert.equal(counts.find(c=>c.id==='all')?.count,all.length);
   assert.equal(counts.filter(c=>c.id!=='all').reduce((n,c)=>n+c.count,0),all.length);
   const category='[data-plugin-category="side-panels"]';
   await click(category);await wait(pressed(category));
   assert.ok((await ids()).includes(fixture));
   const input='input[aria-label="搜索插件"]';
   await ev("document.querySelector("+JSON.stringify(input)+").focus()");
   await send('Input.insertText',{text:fixture});
   await wait("document.querySelectorAll('[data-plugin-select]').length===1");
   assert.deepEqual(await ids(),[fixture]);
   const filters='.plugin-manager__filters button';
   const disabledFilter=filters+':nth-child(3)',enabledFilter=filters+':nth-child(2)';
   await click(disabledFilter);await wait(pressed(disabledFilter));
   assert.deepEqual(await ids(),[fixture]);
   await click(enabledFilter);await wait(exists('.plugin-manager__reset'));
   assert.deepEqual(await ids(),[]);
   assert.equal(await ev(exists('[aria-label="插件详细介绍"]')),false);
   await click('.plugin-manager__reset');await wait(pressed('[data-plugin-category="all"]'));
   assert.equal(await ev("document.querySelector("+JSON.stringify(input)+").value"),'');
   assert.equal(await ev(pressed(filters+':nth-child(1)')),true);
   assert.deepEqual(await ids(),all);
   await shot('catalog-cards');
 });
 await test('A07-card-details-uses-shared-view-preference-and-correct-owner',async()=>{
   const key='ws:preferences:v1:plugin-catalog-view';
   const fixture='review.lifecycle',select='[data-plugin-select="'+fixture+'"]';
   const details='.plugin-manager__card:has('+select+') .plugin-manager__details-link';
   await click(details);await wait(exists('[aria-label="插件详细介绍"]'));
   assert.equal(await ev("document.querySelector("+JSON.stringify(select)+")?.getAttribute('aria-pressed')"),'true');
   assert.equal(await ev("document.querySelector('.plugin-manager__detail [data-plugin]')?.dataset.plugin"),fixture);
   assert.deepEqual(await ev("JSON.parse(localStorage.getItem("+JSON.stringify(key)+"))"),{version:1,viewMode:'list'});
   await shot('catalog-details');
   await reloadCatalog();
   assert.equal(await ev("document.querySelector("+JSON.stringify('[data-plugin-view="list"]')+")?.getAttribute('aria-pressed')"),'true');
 });
 await test('P02-registry-installed-projection-and-react-child-boundary',async()=>{
   await click('#p02-probe');
   await wait("!!document.querySelector('#p02-result')?.textContent&&document.querySelector('#p02-result').textContent!=='pending'");
   assert.equal(await ev("document.querySelector('#p02-result').textContent"),'PASS');
   await click('#p02-bad');
   await wait("document.querySelector('[data-p02-fixture] [role=alert]')?.textContent.includes('此插件页面无法显示')");
   assert.ok(await ev(exists('#p02-good')));
   await shot('p02-child-boundary');
   await click('#p02-good');await wait(exists('[data-p02-good=true]'));
   assert.equal(await ev(exists('[data-p02-fixture] [role=alert]')),false);
   assert.ok(await ev(exists('[data-plugin-select="weavespace.profile"]')));
   await click('#p02-close');await wait("!document.querySelector('[data-p02-fixture]')");
 });
 await test('P06A-real-registry-protected-composition-and-stop',async()=>{
   await click('#p06a-probe');
   await wait("!!document.querySelector('#p06a-result')?.textContent&&document.querySelector('#p06a-result').textContent!=='pending'");
   const facts=JSON.parse(await ev("document.querySelector('#p06a-result').textContent"));
   report.snapshots.push({case:'P06A',...facts});console.log('P06A registry facts',JSON.stringify(facts));
   assert.equal(facts.headless,false);assert.equal(facts.fakeCount,1);assert.equal(facts.fakeStop,true);
   const terminalIdle={rows:1,active:false,declared:1,placed:0};
   assert.deepEqual(facts.terminalFacts,{before:terminalIdle,denied:terminalIdle,deniedCode:'ERR_PLUGIN_PREFERENCE_UNAVAILABLE',started:true,active:{rows:1,active:true,declared:1,placed:1},stopped:true,after:terminalIdle,saved:false,dsh:false});
   assert.equal(facts.before,1,'trusted composition must install exactly one protected workbench');
   assert.equal(facts.count,1);assert.equal(facts.activeBefore,true);assert.equal(facts.nav,'projects');assert.equal(facts.protectedPage,true);
   assert.equal(facts.renders,0);assert.equal(facts.writes,0);assert.equal(facts.stopped,false);
   assert.equal(facts.stopCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
   assert.equal(facts.normal,false);assert.equal(facts.normalCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
   assert.equal(facts.forced,false);assert.equal(facts.forceCode,'ERR_PLUGIN_DEACTIVATE_BLOCKED');
   assert.equal(facts.activeAfter,true);assert.equal(facts.fakeRoute,'projects');assert.equal(facts.dsh,false);
 });
 await test('P06B-real-registry-projection-and-empty-binding-does-not-fallback',async()=>{
   const facts=JSON.parse(await ev("document.querySelector('#p06a-result').textContent")).regionFacts;
   const page='plugin:weavespace.project-workbench:projects';
   assert.deepEqual(facts,{side:'side-dock',bottom:'bottom-dock',sideKeys:['weavespace.workspace-summary:pane-summary'],bottomKeys:['weavespace.dock-status:workspace-status'],tuples:[JSON.stringify([page,'bottom-dock','weavespace.dock-status','workspace-status']),JSON.stringify([page,'side-dock','weavespace.workspace-summary','pane-summary'])],sameProjection:true,headlessRegions:0,spoofRegions:0});
   const factsDom=()=>ev("({sideTabs:document.querySelectorAll('.ws-side-dock__tabs [role=tab]').length,bottom:!!document.querySelector('.ws-dock'),settingsDisabled:document.querySelector('.ws-side-dock__settings').disabled,sideRegion:document.querySelector('.ws-side-dock').dataset.pageRegion??null})");
   try{
    await click('#p06b-legacy');await wait("!!document.querySelector('.ws-dock')&&!!document.querySelector('.ws-side-dock__tabs [role=tab]')");
    const legacy=await factsDom();assert.ok(legacy.sideTabs>0&&legacy.bottom&&!legacy.settingsDisabled);assert.equal(legacy.sideRegion,null);
    await click('#p06b-empty');await wait("!document.querySelector('.ws-dock')&&!document.querySelector('.ws-side-dock__tabs [role=tab]')");
    const empty=await factsDom();assert.deepEqual(empty,{sideTabs:0,bottom:false,settingsDisabled:true,sideRegion:null});
    await shot('p06b-empty-binding');
    await click('#p06b-legacy');await wait("!!document.querySelector('.ws-dock')&&!!document.querySelector('.ws-side-dock__tabs [role=tab]')");
    assert.deepEqual(await factsDom(),legacy);
    report.snapshots.push({case:'P06B',regionFacts:facts,legacy,empty,restored:true});
   }finally{await click('#p06b-close');}
 });
 await test('P08-real-registry-catalog-and-region-allocation-agree',async()=>{
   const f=JSON.parse(await ev("document.querySelector('#p06a-result').textContent")).catalogAllocation;
   report.snapshots.push({case:'P08',...f});console.log('P08 allocation facts',JSON.stringify(f));
   assert.deepEqual(f.legacy,['weavespace.dock-status:workspace-status','review.bottom0:status','review.bottom1:status','review.bottom2:status'],'legacy cap/order positive control');
   assert.deepEqual(f.mount,['review.bottom5:status','weavespace.dock-status:workspace-status','review.bottom0:status','review.bottom1:status'],'actual region accepts explicit priority even after legacy cap');
   assert.equal(f.rejected.filter(p=>p.reason==='capacity-exceeded'&&p.pluginId.startsWith('review.bottom')).length,3);
   assert.equal(f.bottomRenders,0,'discovery and allocation must not render');
   assert.deepEqual(f.catalogAccepted,f.accepted,'P08 catalog must use the same accepted placement facts as the actual region');
   assert.deepEqual(f.catalogRejected,f.rejected,'P08 rejected facts must also match actual allocation');
 });
 await test('P06A-real-shell-missing-and-faulted-workbench-recovery',async()=>{
   const recovery='[data-workbench-recovery=true]',alert=recovery+' [role=alert]';
   const visible=selector=>'!!document.querySelector('+JSON.stringify(selector)+')?.getClientRects().length';
   const bodyButton=label=>ev('(()=>{const b=[...document.querySelectorAll('+JSON.stringify(recovery+' button')+')].find(x=>x.textContent=== '+JSON.stringify(label)+');if(!b||b.disabled)return false;b.click();return true})()');
   for(const mode of ['missing','fault']){
    await click('#p06a-'+mode);
    try{
     await wait(visible(alert));
     assert.equal(await ev("!!document.querySelector('.project-workspace[data-primary-page]')"),false);
     assert.equal(await ev("!!document.querySelector('.project-workspace .editor__area,.project-workspace .ws-side-dock')"),false);
     assert.equal(await ev("document.querySelector('.shell').style.gridTemplateColumns.split(' ').length"),3,'recovery grid is navigation plus one content track');
     await click('#workbench-command-trigger');await wait("!!document.querySelector('.ws-command-palette[open]')");
     for(const id of ['layout.project-sidebar','layout.context-panel'])assert.equal(await ev('document.querySelector('+JSON.stringify('[data-command-id="'+id+'"]')+').disabled'),true);
     assert.equal(await ev("document.querySelector('[data-command-id=\"navigate.plugins\"]').disabled"),false);
     await click('.ws-command-palette [aria-label="关闭命令面板"]');await wait("!document.querySelector('.ws-command-palette[open]')");
     assert.equal(await bodyButton('前往插件管理'),true);
     await wait(visible('.plugin-manager'));
     await click('.workbench-page__back');await wait(visible(alert));
     assert.equal(await ev("document.activeElement?.id"),'workbench-nav-projects');
     await shot('p06a-recovery-'+mode);
     if(mode==='missing'){
      assert.equal(await ev("Array.from(document.querySelectorAll('[data-workbench-recovery] button')).some(b=>b.textContent.includes('重试'))"),false);
     }else{
      await click('#p06a-release-fault');assert.equal(await bodyButton('重试工作台'),true);
      await wait(visible('[data-p06a-recovered=true]'));
      assert.equal(await ev("document.querySelector('.project-workspace').dataset.primaryPage"),'plugin:weavespace.project-workbench:projects');
      assert.equal(await ev("!!document.querySelector('[data-workbench-recovery]')"),false);
      await shot('p06a-recovered');
     }
    }finally{
     await click('#p06a-close-recovery');await wait(exists('#catalog-frame'));
    }
   }
 });
 await test('P07C04-real-shell-manager-missing-render-fault-retry-and-no-loop',async()=>{
   const recovery='[data-plugin-manager-recovery]';
   const visible=selector=>'!!document.querySelector('+JSON.stringify(selector)+' )?.getClientRects().length';
   const managerData=field=>'document.querySelector('+JSON.stringify(recovery)+')?.dataset.'+field;
   for(const mode of ['missing','fault']){
    await click('#p07c04-'+mode);
    try{
     await wait(exists('#workbench-nav-plugins'));
     await nativeClick('#workbench-nav-plugins');
     await wait(visible(recovery));
     assert.equal(await ev("document.querySelector('.workbench-page:not([data-workbench-recovery])')?.dataset.pageKind"),'plugins');
     if(mode==='missing'){
      assert.equal(await ev(managerData('managerTrusted')),'false');
      assert.equal(await ev(exists('[data-plugin-manager-retry]')),false,'missing manager must not expose a retry action');
     }else{
      await wait(managerData('managerActive')+"==='true'");
      assert.equal(await ev(managerData('managerTrusted')),'true');
      assert.equal(await ev(managerData('managerActive')),'true');
      assert.equal(await ev(exists('[data-plugin-manager-retry]')),true);
      await nativeClick('[data-plugin-manager-retry]');
      await wait(visible(recovery));await delay(250);
      assert.equal(await ev(exists('[data-plugin-manager-retry]')),true,'failed render retry remains on the recovery page');
      await click('#p07c04-release-fault');
      await nativeClick('[data-plugin-manager-retry]');
      await wait(visible('[data-p07c04-manager-rendered]'));
      assert.equal(await ev(exists(recovery)),false,'successful retry replaces the recovery surface');
     }
     await delay(250);
     assert.equal(await ev("document.querySelector('.workbench-page:not([data-workbench-recovery])')?.dataset.pageKind"),'plugins','no automatic navigation loop');
     await shot('p07c04-'+mode+'-recovery');
     await nativeClick('.workbench-page__back');
     await wait("document.activeElement?.id==='workbench-nav-projects'");
    }finally{
     await click('#p07c04-close');await wait(exists('#catalog-frame'));
    }
   }
 });
 await test('A08-catalog-frame-responsive-cards-and-scroll',async()=>{
   await click('#catalog-frame');
   await wait("document.querySelectorAll('[data-plugin-select]').length>=32");
   const facts=()=>ev("(()=>{const q=s=>document.querySelector(s),g=e=>({w:e.clientWidth,h:e.clientHeight,sw:e.scrollWidth,sh:e.scrollHeight,y:e.getBoundingClientRect().y,overflow:getComputedStyle(e).overflowY}),p=q('.workbench-page'),m=q('.plugin-manager'),c=q('.plugin-manager__cards');return {page:g(p),manager:g(m),cards:g(c),cols:getComputedStyle(c).gridTemplateColumns.split(' ').length,root:g(document.documentElement)}})()");
   await click('[data-plugin-view="cards"]');
   for(const viewport of [{width:1440,height:900},{width:800,height:660},{width:800,height:560},{width:600,height:480},{width:390,height:480}]){
     await send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
     await wait("innerWidth==="+viewport.width+"&&innerHeight==="+viewport.height);
     const g=await facts();report.snapshots.push({case:'A08',viewport,...g});
     assert.ok(g.page.sh<=g.page.h+1&&g.root.sh<=g.root.h+1&&g.root.sw<=g.root.w+1,JSON.stringify(g));
     assert.ok(g.manager.w>0&&g.cards.w>0&&g.cards.sw<=g.cards.w+1,JSON.stringify(g));
     if(viewport.width===1440)assert.ok(g.cols>=3,JSON.stringify(g));
     if(viewport.width===600)assert.equal(g.cols,1);
     const sel=viewport.height<=700?'.plugin-manager':'.plugin-manager__cards';
     assert.ok(await ev("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");e.scrollTop=e.scrollHeight;return e.scrollTop>0&&Math.abs(e.scrollHeight-e.clientHeight-e.scrollTop)<=2})()"),'last content reachable by internal scrolling '+JSON.stringify(viewport));
     await shot('catalog-cards-'+viewport.width);
     assert.equal(await ev('window.scrollY'),0);
   }
 });
 await test('A09-catalog-frame-list-detail-and-short-window',async()=>{
   await click('[data-plugin-view="list"]');
   const last='[data-plugin-select="review.catalog-31"]';
   const facts=()=>ev("(()=>{const q=s=>document.querySelector(s),g=e=>({w:e.clientWidth,h:e.clientHeight,sw:e.scrollWidth,sh:e.scrollHeight,x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,overflow:getComputedStyle(e).overflowY}),l=q('.plugin-manager__list'),d=q('.plugin-manager__detail'),p=q('.workbench-page');return {list:g(l),detail:g(d),page:g(p),root:g(document.documentElement)}})()");
   for(const viewport of [{width:1440,height:900},{width:800,height:660},{width:800,height:560},{width:600,height:480},{width:390,height:480}]){
     await send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
     await wait("innerWidth==="+viewport.width+"&&innerHeight==="+viewport.height);
     const g=await facts();report.snapshots.push({case:'A09',viewport,...g});
     assert.ok(g.page.sh<=g.page.h+1&&g.root.sh<=g.root.h+1&&g.root.sw<=g.root.w+1,JSON.stringify(g));
     assert.ok(g.list.h>=96&&g.detail.h>=96&&g.list.sw<=g.list.w+1&&g.detail.sw<=g.detail.w+1,'list and detail must remain independently usable in short windows '+JSON.stringify({viewport,g}));
     assert.ok(viewport.width===1440?g.detail.x>g.list.x:g.detail.y>g.list.y,JSON.stringify(g));
     await ev("document.querySelector("+JSON.stringify(last)+").scrollIntoView({block:'nearest',inline:'nearest'})");
     await click(last);
     assert.equal(await ev("document.querySelector('.plugin-manager__detail [data-plugin]')?.dataset.plugin"),'review.catalog-31');
     assert.ok(await ev("document.querySelector('.plugin-manager__list').scrollTop>0"),'list scrolled independently');
     await ev("(()=>{const e=document.querySelector('.plugin-manager__detail');e.scrollTop=e.scrollHeight;return e.scrollTop})()");
     const after=await facts();assert.ok(after.page.sh<=after.page.h+1&&after.root.sh<=after.root.h+1);
     await shot('catalog-list-'+viewport.width);
   }
   await send('Emulation.clearDeviceMetricsOverride');
 });
 exit=report.cases.length===16&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'lifecycle-browser.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
