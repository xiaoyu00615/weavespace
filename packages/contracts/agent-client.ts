/** Renderer-safe DSH readiness contract. No execution authority in v1 pre-release. */
export interface AgentProject {readonly projectId:string;readonly name:string}
export interface AgentStatus {
 readonly version:1;
 readonly engine:'dsh';
 readonly state:'blocked';
 readonly reason:'isolation-unverified';
 readonly executionEnabled:false;
}
export interface AgentClientPort {
 projects(signal:AbortSignal):Promise<readonly AgentProject[]>;
 status(projectId:string,signal:AbortSignal):Promise<AgentStatus>;
}
