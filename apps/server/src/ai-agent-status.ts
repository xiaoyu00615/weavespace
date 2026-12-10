import type {AgentStatus} from '../../../packages/contracts/agent-client.ts';
/** Build-time gate, not a client-supplied readiness flag. No worker launch. */
export function currentAgentStatus():AgentStatus{
 return Object.freeze({version:1,engine:'dsh',state:'blocked',reason:'isolation-unverified',executionEnabled:false});
}
