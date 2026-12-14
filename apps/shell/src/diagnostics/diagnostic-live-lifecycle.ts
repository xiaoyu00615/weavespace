/** UI-owned live reading policy, independent of transport and React.
 * Entering the live tab is the activation; user pause/filter and failed
 * admission always take precedence over automatic visibility recovery.
 */
import type {DiagnosticQuery} from '../client/diagnostic-client.ts';
import type {createDiagnosticSession} from './diagnostic-session.ts';
type Session=ReturnType<typeof createDiagnosticSession>;
export function createDiagnosticLiveLifecycle(session:Session,visible:()=>boolean,allowed:()=>boolean,clock:()=>number=Date.now){
 let wanted=false,background=false,last=0,deferred:DiagnosticQuery|null=null;
 const safe=()=>allowed()&&visible();
 const recoverable=()=>['idle','loading','ready'].includes(session.snapshot().phase);
 function start(query:DiagnosticQuery){
  deferred=null;wanted=query.source==='live';background=wanted&&!visible();
  if(!allowed()){wanted=false;background=false;deferred=null;return;}
  if(!visible()){session.pause();if(wanted)deferred=query;return;}
  last=clock();session.start(query);
 }
 function pause(){wanted=false;background=false;deferred=null;session.pause();}
 function resume(){
  if(!safe()||!recoverable())return;
  wanted=true;background=false;last=clock();if(deferred){const query=deferred;deferred=null;session.start(query);}else session.resume();
 }
 function visibilityChanged(){
  if(!allowed()){wanted=false;background=false;return;}
  if(!visible()){
   if(wanted&&recoverable()){background=true;session.pause();}
   else{wanted=false;background=false;if(session.snapshot().phase==='loading')session.pause();}
   return;
  }
  if(background&&wanted&&deferred){const query=deferred;start(query);}
  else if(background&&wanted&&recoverable())resume();
  else background=false;
 }
 function tick(){
  if(!wanted||!safe())return;
  const s=session.snapshot();
  if(!recoverable()){wanted=false;background=false;deferred=null;return;}
  if(s.paused||s.phase!=='ready')return;
  // Bounded sequential catch-up of the existing forward-only cursor.
  // Do not create a parallel read or change the server paging contract.
  if(clock()-last<(s.hasMore?250:3000))return;
  last=clock();void session.next();
 }
 return Object.freeze({start,pause,resume,visibilityChanged,tick,refresh(){if(safe()){last=clock();void session.next();}}});
}
