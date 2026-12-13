import {parseAiTurnHistory,type AiTurnHistory} from './ai-turn-view.ts';
import {parseRunMetrics} from './ai-run-metrics.ts';

export type SessionUsageStatus='empty'|'complete'|'partial'|'unreported'|'invalid'|'unavailable';
export interface SessionUsageSummary {
 readonly status:SessionUsageStatus;
 readonly totalTurns:number;
 readonly reportedTurns:number;
 readonly unreportedTurns:number;
 readonly invalidTurns:number;
 readonly unavailableTurns:number;
 readonly inputTokens:number|null;
 readonly outputTokens:number|null;
 readonly totalTokens:number|null;
}

const empty=():SessionUsageSummary=>Object.freeze({
 status:'empty',totalTurns:0,reportedTurns:0,unreportedTurns:0,invalidTurns:0,unavailableTurns:0,
 inputTokens:null,outputTokens:null,totalTokens:null
});

/** Derive a truthful aggregate from validated per-turn provider Usage; never persist a second ledger. */
export function summarizeSessionUsage(history:AiTurnHistory):SessionUsageSummary{
 // Usage is a projection of confirmed history, not a transport capability gate.
 // Validate both text and image descriptors without changing legacy wire admission.
 const validated=parseAiTurnHistory(history,true);
 // Legacy V1 is projected one message per row. Count the user row as one
 // unreported turn and its following assistant row as the same turn.
 const turns=validated.turns.filter(turn=>!(turn.status==='legacy'&&turn.assistant&&!turn.user));
 if(!turns.length)return empty();
 let reportedTurns=0,unreportedTurns=0,invalidTurns=0,unavailableTurns=0;
 let input=0,output=0,total=0,overflow=false;
 for(const turn of turns){
  if(turn?.metricsState==='unavailable'){unavailableTurns++;continue;}
  if(turn?.metricsState==='invalid'){invalidTurns++;continue;}
  if(turn?.metrics){
   const metrics=parseRunMetrics(turn.metrics);
   if(!metrics){invalidTurns++;continue;}
   const usage=metrics.usage;
   if(!usage){unreportedTurns++;continue;}
   reportedTurns++;
   const nextInput=input+usage.inputTokens,nextOutput=output+usage.outputTokens,nextTotal=total+usage.totalTokens;
   if(!Number.isSafeInteger(nextInput)||!Number.isSafeInteger(nextOutput)||!Number.isSafeInteger(nextTotal)||
      nextInput<0||nextOutput<0||nextTotal<0){overflow=true;continue;}
   input=nextInput;output=nextOutput;total=nextTotal;
   continue;
  }
  unreportedTurns++;
 }
 const totalTurns=turns.length;
 let status:SessionUsageStatus;
 if(overflow)status='invalid';
 else if(reportedTurns===totalTurns)status='complete';
 else if(reportedTurns>0)status='partial';
 else if(unavailableTurns>0)status='unavailable';
 else if(invalidTurns>0)status='invalid';
 else status='unreported';
 return Object.freeze({
  status,totalTurns,reportedTurns,unreportedTurns,invalidTurns,unavailableTurns,
  inputTokens:reportedTurns&&!overflow?input:null,
  outputTokens:reportedTurns&&!overflow?output:null,
  totalTokens:reportedTurns&&!overflow?total:null
 });
}
