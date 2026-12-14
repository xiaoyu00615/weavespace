// Test-only diagnostics: bounded, read-only; never log credentials, URLs, paths, or buffers.
export function createNativeDiagnostics(){
 const report={events:{mainNavigation:0,exceptions:0,consoleErrors:0,networkFailures:0,canceledRequests:0,targetCrashes:0},failures:[],boot:null,probe:null};
 let expectedKey=null,previousOrigin=null;
 const remember=(entry)=>{if(report.failures.length<8)report.failures.push(entry);};
 return {
  report,
  expectBoot(key,origin){expectedKey=key;previousOrigin=origin;report.boot={previousOrigin:origin};},
  observe(m){
   switch(m.method){
    case 'Page.frameNavigated':if(!m.params?.frame?.parentId)report.events.mainNavigation++;break;
    case 'Runtime.exceptionThrown':report.events.exceptions++;break;
    case 'Runtime.consoleAPICalled':if(m.params?.type==='error')report.events.consoleErrors++;break;
    case 'Network.loadingFailed':report.events.networkFailures++;if(m.params?.canceled)report.events.canceledRequests++;break;
    case 'Inspector.targetCrashed':report.events.targetCrashes++;break;
   }
  },
  evaluationFailed(stack,error){
   const frames=String(stack??'').split('\n').flatMap(line=>line.match(/[\w.-]+\.mjs:\d+:\d+/g)??[]).slice(0,5);
   remember({kind:'evaluate',frames,transportTimeout:String(error).includes('CDP timeout Runtime.evaluate')});
  },
  waitFailed(label){remember({kind:'wait',label});},
  socketClosed(code){report.socketCloseCode=code;},
  async probe(ev,connected){
   if(!connected){report.probe={status:'socket-not-open'};return;}
   const expression='(()=>{const s=window.__wsLifecycle?.();return {origin:performance.timeOrigin,readyState:document.readyState,hasLifecycle:typeof window.__wsLifecycle==="function",mode:s?.mode??null,workspaceMode:s?.workspaceMode??null,workspaceKeyMatches:s?.workspaceKey==='+JSON.stringify(expectedKey)+',newOrigin:performance.timeOrigin!=='+JSON.stringify(previousOrigin)+',toolbar:!!document.querySelector(".toolbar__mode"),panes:document.querySelectorAll(".pane").length,helpOpen:!!document.querySelector(".ws-doc-help"),imageCount:document.querySelectorAll(".ws-image-viewer img").length}})()';
   try{report.probe={status:'observed',snapshot:await ev(expression)};}
   catch{report.probe={status:'unavailable'};}
  },
 };
}
