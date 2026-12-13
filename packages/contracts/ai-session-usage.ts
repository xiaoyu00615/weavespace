import type {AiTurnHistory} from './ai-turn-view.ts';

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

/** RED scaffold: implementation is intentionally incomplete until AIUX07 tests define it. */
export function summarizeSessionUsage(_history:AiTurnHistory):SessionUsageSummary{
 return Object.freeze({status:'empty',totalTurns:0,reportedTurns:0,unreportedTurns:0,invalidTurns:0,unavailableTurns:0,inputTokens:null,outputTokens:null,totalTokens:null});
}
