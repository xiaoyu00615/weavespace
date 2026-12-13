/** Public, data-only projection of actual provider usage and monotonic run timing. */
export interface ProviderUsage {readonly inputTokens:number;readonly outputTokens:number;readonly totalTokens:number}
export interface RunMetrics {
 readonly version:1;readonly startedAt:string;readonly endedAt:string;readonly elapsedMs:number;
 readonly firstVisibleMs:number|null;readonly usage:ProviderUsage|null;
}
const keys=(v:unknown,expected:readonly string[],exact:boolean):Record<string,unknown>|null=>{
 if(!v||typeof v!=='object'||Array.isArray(v))return null;
 const p=Object.getPrototypeOf(v);if(p!==Object.prototype&&p!==null)return null;
 const own=Reflect.ownKeys(v);
 if(exact?own.length!==expected.length:!expected.every(k=>own.includes(k)))return null;
 const out=Object.create(null) as Record<string,unknown>;
 for(const k of expected){const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!('value' in d)||!d.enumerable)return null;out[k]=d.value;}
 return out;
};
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&!Object.is(v,-0);
const instant=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function parseProviderUsage(value:unknown):ProviderUsage|null{
 const r=keys(value,['prompt_tokens','completion_tokens','total_tokens'],false);
 if(!r||!count(r.prompt_tokens)||!count(r.completion_tokens)||!count(r.total_tokens))return null;
 return Object.freeze({inputTokens:r.prompt_tokens,outputTokens:r.completion_tokens,totalTokens:r.total_tokens});
}
export function parseNormalizedProviderUsage(value:unknown):ProviderUsage|null{
 const r=keys(value,['inputTokens','outputTokens','totalTokens'],true);
 if(!r||!count(r.inputTokens)||!count(r.outputTokens)||!count(r.totalTokens))return null;
 return Object.freeze({inputTokens:r.inputTokens,outputTokens:r.outputTokens,totalTokens:r.totalTokens});
}
export function parseRunMetrics(value:unknown):RunMetrics|null{
 const r=keys(value,['version','startedAt','endedAt','elapsedMs','firstVisibleMs','usage'],true);
 if(!r||r.version!==1||!instant(r.startedAt)||!instant(r.endedAt)||!count(r.elapsedMs)||
    !(r.firstVisibleMs===null||count(r.firstVisibleMs)&&r.firstVisibleMs<=r.elapsedMs))return null;
 const usage=r.usage===null?null:parseNormalizedProviderUsage(r.usage);
 if(r.usage!==null&&!usage)return null;
 return Object.freeze({version:1,startedAt:r.startedAt,endedAt:r.endedAt,elapsedMs:r.elapsedMs,firstVisibleMs:r.firstVisibleMs as number|null,usage});
}
