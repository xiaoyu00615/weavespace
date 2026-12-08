/**
 * Host-only AI composition root.
 * The server supplies already trusted project runtime, permission policy,
 * native directory handles, model catalog and per-user credential vault.
 * This factory does not create routes or expose secrets to the renderer.
 */
import {createProjectSessionService,type ProjectSessionServiceDeps} from './ai-project-session-service.ts';
import {createGlobalModelConfig,type GlobalModelDeps} from '../../../packages/ai/global-model-config.ts';
import {createProjectChatRuntime} from '../../../packages/ai/project-chat-runtime.ts';

export interface HostAiServicesDeps {
 readonly actorId:string;
 readonly sessions:ProjectSessionServiceDeps;
 readonly models:GlobalModelDeps;
}
export function createHostAiServices(deps:HostAiServicesDeps){
 if(!deps.actorId||deps.sessions.actorId!==deps.actorId)throw new Error('AI actor binding mismatch');
 const sessions=createProjectSessionService(deps.sessions);
 const models=createGlobalModelConfig(deps.models);
 const chat=createProjectChatRuntime({actorId:deps.actorId,sessions,models});
 return Object.freeze({sessions,models,chat});
}
