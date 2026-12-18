export type AiProjectAuthorizationState='authorized'|'not-authorized'|'unavailable';
export type AiProjectAuthorizationRow=Readonly<{
 projectId:string;name:string;state:AiProjectAuthorizationState;
}>;
export type AiProjectAuthorizationRead=
 | Readonly<{status:'ready';projects:readonly AiProjectAuthorizationRow[]}>
 | Readonly<{status:'unavailable'}>;
export const AI_PROJECT_AUTHORIZATION_READ_ACTION='project-authorization-read';

const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>
 !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));

/** Only the bounded read view is accepted; no future edit or identity fields. */
export function parseAiProjectAuthorizationRead(value:unknown):Extract<AiProjectAuthorizationRead,{status:'ready'}>|null{
 if(!exact(value,['status','projects'])||value.status!=='ready'||!Array.isArray(value.projects)||value.projects.length>512)return null;
 const ids=new Set<string>(),projects:AiProjectAuthorizationRow[]=[];
 for(const row of value.projects){
  if(!exact(row,['projectId','name','state']))return null;
  const {projectId,name,state}=row;
  if(typeof projectId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(projectId)||ids.has(projectId)||
   typeof name!=='string'||!name.trim()||name.length>1024||
   state!=='authorized'&&state!=='not-authorized'&&state!=='unavailable')return null;
  ids.add(projectId);projects.push({projectId,name,state});
 }
 return {status:'ready',projects};
}
