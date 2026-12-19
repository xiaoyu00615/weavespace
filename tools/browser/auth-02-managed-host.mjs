import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createAiHostExtension} from '../../apps/server/src/ai-host-extension.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {inspectProjectRoot} from '../../packages/project-registry/root-status.ts';
const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth02-browser-'));
const store=join(base,'store');mkdirSync(store);
const projects=['a','b','c'].map(letter=>{
 const rootDir=join(base,letter);mkdirSync(rootDir);
 const {canonicalRoot,rootToken}=inspectProjectRoot(rootDir);
 return {projectId:`project-${letter}`,name:`Fixture ${letter.toUpperCase()}`,rootDir,canonicalRoot,rootToken,grantedAt:'2026-12-18T00:00:00.000Z',grantSource:'os-dialog'};
});
writeFileSync(join(store,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:projects.map(x=>x.projectId),revoked:[],projects,hidden:[],trash:[],metadata:[]}));
const forbidden=()=>{throw Error('synthetic test must not contact Provider, native or vault');};
const server=await createShellServer({port:5186,managedStore:{dir:store},allowedOrigins:['http://127.0.0.1:5187'],
 createLocalExtension:deps=>createAiHostExtension({...deps,config:{
  native:new Proxy({}, {get:()=>forbidden}),
  projects:[projects[0],projects[2]],models:{catalog:[],vault:{read:forbidden,write:forbidden,remove:forbidden},canUse:()=>false,canManage:()=>false,fetcher:forbidden}
 }})});
renameSync(projects[2].rootDir,join(base,'old-c'));
console.log('Host ready');
const close=async()=>{try{await server.close();}finally{rmSync(base,{recursive:true,force:true});}};
process.once('SIGTERM',close);process.once('SIGINT',close);
