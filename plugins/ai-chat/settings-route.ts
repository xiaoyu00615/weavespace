import type {AiClientPort} from '../../packages/contracts/ai-client.ts';

export type AiSettingsRoute='provider'|'legacy'|'unavailable'|'unconfirmed';

/** Availability is a separate boundary from provider API negotiation.
 * An unavailable Host is not evidence of an older provider API.
 */
export async function resolveAiSettingsRoute(port:Pick<AiClientPort,'availability'|'providerSettings'>):Promise<AiSettingsRoute>{
 try{
  const available=await port.availability?.()??'available';
  if(available==='not-allowed'||available==='unavailable')return 'unavailable';
  if(available!=='available')return 'unconfirmed';
 }catch{return 'unconfirmed';}
 if(!port.providerSettings)return 'legacy';
 if(!port.providerSettings.supported)return 'provider';
 try{return await port.providerSettings.supported()?'provider':'legacy';}
 catch{return 'unconfirmed';}
}
