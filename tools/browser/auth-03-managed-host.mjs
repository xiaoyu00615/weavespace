/**
 * Browser fixture for AUTH-03 project authorization management.
 * Uses the real server composition (createShellServer + readAiStartup with
 * --project-authorization equivalent) on a synthetic development Store.
 * Only the native credential vault and the native confirmation dialog are
 * replaced by in-memory stubs; no real user data, credentials or dialogs.
 */
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createShellServer} from '../../apps/server/src/server.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {inspectProjectRoot} from '../../packages/project-registry/root-status.ts';
import {readAiStartup} from '../../apps/server/src/ai-startup.ts';
import {createBootstrapStore} from '../dev/v01-ai-bootstrap.mjs';

const port=Number(process.argv[2]||process.env.WS_AUTH03_HOST_PORT||5177);
const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth03-browser-'));
const store=join(base,'store');
mkdirSync(store);
writeFileSync(join(store,'.weavespace-store-kind.json'),JSON.stringify({version:1,kind:'development'})+'\n');
const projects=['a','b'].map(letter=>{
 const rootDir=join(base,letter);
 mkdirSync(rootDir);
 const {canonicalRoot,rootToken}=inspectProjectRoot(rootDir);
 return {projectId:`project-${letter}`,name:letter.toUpperCase(),rootDir,canonicalRoot,rootToken,
  grantedAt:'2026-12-19T00:00:00.000Z',grantSource:'os-dialog'};
});
writeFileSync(join(store,'workspace.json'),serializeConfig({
 version:5,commitSeq:0,issuedIds:projects.map(p=>p.projectId),revoked:[],hidden:[],trash:[],metadata:[],projects,
}));
const receipts=new Map();
const vault={
 read:key=>receipts.get(key)??null,
 write:(key,value)=>{receipts.set(key,value);return true;},
 remove:key=>receipts.delete(key),
};
const initial={version:1,projects:[{projectId:projects[0].projectId,rootToken:projects[0].rootToken}],catalog:[]};
createBootstrapStore(store,vault).save(initial);
const nativeStub={listNames:()=>[],openDirectory:()=>{throw Error('native session storage is not used by this UI fixture');}};
const compose=readAiStartup(
 JSON.stringify(initial),'win32',
 path=>{
  if(path.includes('ai_session_native.node'))return nativeStub;
  if(path.includes('ai_credential_vault.node'))return vault;
  throw Error('unexpected native module request');
 },
 store,true,'strict',undefined,undefined,true,
 async()=>true,
);
if(!compose)throw Error('AI startup composition unavailable');
const server=await createShellServer({
 port,
 managedStore:{dir:store,enableOwnedReadAuthority:true},
 createLocalExtension:deps=>{
  const extension=compose(deps);
  if(!extension)throw Error('project authorization extension unavailable');
  return extension;
 },
});
console.log('AUTH03 fixture Host ready port='+port);
const close=async()=>{try{await server.close();}finally{rmSync(base,{recursive:true,force:true});}};
process.once('SIGTERM',()=>void close());
process.once('SIGINT',()=>void close());
