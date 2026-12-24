import {randomBytes} from 'node:crypto';
/** Trusted local launcher's input broker. One pending confirmation; exact one-use challenge.
 *  Once closed (launcher stop or stdin EOF), every later request is denied immediately:
 *  a disconnected operator console must never leave a Host-side prompt waiting for the
 *  full timeout before failing closed. Closing is idempotent and never prints new prompts.
 */
export function attachAiModeTerminal(child,report=console.log){
 let pending,closed=false;
 const answer=approved=>{
  if(!pending)return;
  const {id,timer}=pending;pending=undefined;clearTimeout(timer);
  if(child.connected)try{child.send({type:'ws-ai-mode-answer',id,approved},()=>{});}catch{}
 };
 const receive=m=>{
  if(!m||typeof m!=='object')return;
  if(m.type==='ws-ai-mode-dismiss'&&pending?.id===m.id){clearTimeout(pending.timer);pending=undefined;return;}
  if(m.type!=='ws-ai-mode-request'||typeof m.id!=='string'||!/^[0-9a-f-]{36}$/.test(m.id)||typeof m.remember!=='boolean')return;
  if(closed){if(child.connected)try{child.send({type:'ws-ai-mode-answer',id:m.id,approved:false},()=>{});}catch{}return;}
  if(pending){if(child.connected)child.send({type:'ws-ai-mode-answer',id:m.id,approved:false},()=>{});return;}
  const timer=setTimeout(()=>answer(false),60_000);
  const code=randomBytes(4).toString('hex').toUpperCase();
  pending={id:m.id,timer,code};
  report('AI TRUST REQUEST | '+(m.remember?'remember across restarts':'this run only'));
  report('Only use trusted plugins. AI model settings and requests will skip per-operation approval.');
  report('To authorize, type TRUST '+code+' then Enter; type DENY to cancel.');
 };
 child.on('message',receive);
 const close=()=>{if(closed)return;closed=true;answer(false);};
 return {line(input){if(closed||!pending)return false;if(input==='TRUST '+pending.code){answer(true);return true;}if(input==='DENY'){answer(false);return true;}return false;},close};
}
