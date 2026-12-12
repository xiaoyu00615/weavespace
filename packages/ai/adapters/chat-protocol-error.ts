import {ModelServiceError} from '../model-service.ts';
import type {AiProviderProtocolCode} from '../../contracts/ai-provider-settings.ts';
/** Safe parser rule identifier; never upstream JSON or field values. */
export class ChatProtocolError extends ModelServiceError {
 readonly protocolCode:AiProviderProtocolCode;
 constructor(protocolCode:AiProviderProtocolCode){super('protocol');this.protocolCode=protocolCode;}
}
