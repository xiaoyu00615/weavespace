import assert from 'node:assert/strict';

const nav='#workbench-nav-diagnostics',primary='[data-primary-page="plugin:weavespace.diagnostics-page:diagnostics"]';
const owner='weavespace.diagnostics-page',select='[data-plugin-select="'+owner+'"]',toggle='[data-plugin="'+owner+'"]';
const query='[data-host-diagnostic-query]',command='[data-command-id="navigate.diagnostics"]';
const pref='ws:preferences:v1:plugin-extensions';
const q=s=>'document.querySelector('+JSON.stringify(s)+')';

/** Reuse 215's owned Host, real Chrome/CDP and normal UI controls. No state injection. */
export async function verifyDiagnosticsPageLifecycle({ev,wait,click,fill,delay,ready,snapshot,assertPrivate,createWhileDisabled,waitForPublished,currentRun,oldRun,countReads,closeBrowser,launch,ensureManaged,screenshot,pass}){
 const active=()=>ev(q(toggle)+'?.dataset.active');
 const preference=()=>ev('JSON.parse(localStorage.getItem('+JSON.stringify(pref)+')||"{}").overrides?.['+JSON.stringify(owner)+']??null');
 const plugins=async()=>{await click('#workbench-nav-plugins');await click('[data-plugin-category="all"]');await click(select);await wait('!!'+q(toggle));};
 const palette=async(enabled)=>{
  await click('#workbench-command-trigger');await fill('.ws-command-palette input','诊断');
  await wait('!!'+q(command));
  assert.equal(await ev(q(command)+'.disabled'),!enabled);
  if(enabled){await click(command);await wait('!!'+q(primary));}
  else await click('.ws-command-palette button[aria-label="关闭命令面板"]');
 };
 assert.equal(await ev('document.querySelectorAll('+JSON.stringify(primary)+').length'),1);
 assert.equal(await ev(q(primary)+'.dataset.pageKind'),'diagnostics');
 // Start a fresh, unpaused live subscription before leaving it.
 await click('[data-diagnostic-tab=overview]');await click('[data-diagnostic-tab=live]');await ready();
 const before=countReads();assert.ok(before>0);
 await plugins();assert.equal(await active(),'true');assert.equal(await ev('!!'+q(query)),false);
 const off=countReads();
 await click(toggle);await wait(q(toggle)+'?.dataset.active==="false"');
 await wait('!'+q(nav));assert.equal(await preference(),false);
 assert.equal(await ev('!!'+q(primary)),false);
 await palette(false);
 const expectedFileEvents=await createWhileDisabled();await delay(3500);
 assert.equal(countReads(),off,'no further diagnostic read request starts while page is off and plugin disabled');
 await screenshot('P05A-disabled');
 pass('P05A-B01',{scope:'real contributed frame, native toggle, unavailable command, persisted disable, zero read starts, Host records while disabled',readsBeforeLeave:before,readsAfterLeave:off,fileEvents:expectedFileEvents});
 await click('#workbench-nav-projects');await closeBrowser();await launch('managed-chrome-disabled-restart');await ensureManaged();
 await plugins();assert.equal(await active(),'false');assert.equal(await preference(),false);assert.equal(await ev('!!'+q(nav)),false);
 await palette(false);assert.equal(countReads(),0,'disabled page must not read logs after actual Chrome restart');
 await click(toggle);await wait(q(toggle)+'?.dataset.active==="true"');await wait('!!'+q(nav));
 assert.equal(await preference(),true);
 assert.equal(await ev('document.querySelectorAll('+JSON.stringify(nav)+').length'),1);
 await palette(true);
 assert.equal(await ev('document.querySelectorAll('+JSON.stringify(primary)+').length'),1);
 assert.equal(await ev('!!'+q(query)),false,'reenable starts no live reader before the live tab is entered');
 assert.equal(countReads(),0);
 await click('[data-diagnostic-tab=live]');await ready();
 let list=await snapshot();assert.equal(list.filter(r=>r.run===currentRun&&r.event==='FILE_OPERATION_RESULT').length,expectedFileEvents);
 assert.equal(list[0]?.event,'FILE_OPERATION_RESULT');assertPrivate(list);
 // History contains only confirmed published segments, not the current recorder queue.
 // Observe the actual scheduled publication before asserting exact UI history.
 await click('[data-diagnostic-tab=history]');await wait(q('[data-host-diagnostic-state]')+'?.dataset.hostDiagnosticState==="idle"');
 const published=await waitForPublished(expectedFileEvents);
 await click('[data-host-diagnostic-start]');await ready();list=await snapshot();
 assert.ok(list.some(r=>r.run===oldRun&&r.event==='FILE_OPERATION_RESULT'),'prior native history survives');
 assert.equal(list.filter(r=>r.run===currentRun&&r.event==='FILE_OPERATION_RESULT').length,expectedFileEvents,'records emitted while disabled remain readable from native history');
 assertPrivate(list);
 await screenshot('P05A-history-after-reenable');
 pass('P05A-B02',{scope:'actual Chrome process restart, inactive preference, enable, command routing, live/native history preserved',fileEvents:expectedFileEvents,published});
 // One current reader per live entry, and no further starts after leaving.
 await click('[data-diagnostic-tab=live]');await ready();
 const mounted=countReads();await delay(3200);
 const polled=countReads();assert.ok(polled>mounted&&polled-mounted<=2,'one live polling cadence after reentry');
 await click('#workbench-nav-projects');await wait('!'+q(primary));
 const stopped=countReads();await delay(3500);assert.equal(countReads(),stopped);
 pass('P05A-B03',{scope:'single polling cadence and no new read starts after unmount',mounted,polled,stopped});
 // Hidden rail preference must not remove the ACTIVE command route.
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 await click('[data-navigation-visible="diagnostics"]');await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")&&!'+q(nav));
 await palette(true);assert.equal(await ev('!!'+q(primary)),true);assert.equal(await ev('!!'+q(nav)),false);
 await click('#workbench-nav-projects');
 await click('#workbench-navigation-settings');await click('[data-navigation-visible="diagnostics"]');await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")&&!!'+q(nav));
 assert.equal(countReads(),stopped,'hidden navigation and overview must not initiate a live read');
 pass('P05A-B05',{scope:'real hidden navigation preference leaves active command accessible; restores original rail without extra reads'});
}
