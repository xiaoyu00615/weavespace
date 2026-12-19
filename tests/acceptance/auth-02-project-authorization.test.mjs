import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createAiHostExtension} from '../../apps/server/src/ai-host-extension.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {inspectProjectRoot} from '../../packages/project-registry/root-status.ts';

const lookup='project-authorization-read';
async function fixture(work,{withAi=true}={}){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth02-'));
 let server;
 try{
  const store=join(base,'store'),config=join(store,'workspace.json');
  mkdirSync(store);
  const projects=['a','b','c'].map(letter=>{
   const rootDir=join(base,`root-${letter}`);mkdirSync(rootDir);
   const info=inspectProjectRoot(rootDir);assert.equal(info.status,'READY','fixture requires real directory identity');
   return {projectId:`project-${letter}`,name:`Fixture ${letter.toUpperCase()}`,rootDir,
    canonicalRoot:info.canonicalRoot,rootToken:info.rootToken,
    grantedAt:'2026-12-18T00:00:00.000Z',grantSource:'os-dialog'};
  });
  const original=serializeConfig({version:5,commitSeq:0,issuedIds:projects.map(x=>x.projectId),
   revoked:[],projects,hidden:[],trash:[],metadata:[]});
  writeFileSync(config,original);
  const denySideEffect=()=>assert.fail('authorization read must not use native sessions, credentials or provider transport');
  server=await createShellServer({port:0,managedStore:{dir:store},
   ...(withAi?{createLocalExtension:deps=>createAiHostExtension({...deps,config:{
    native:new Proxy({}, {get:()=>denySideEffect}),
    projects:[projects[0],projects[2]].map(({projectId,rootToken})=>({projectId,rootToken})),
    models:{catalog:[],vault:{read:denySideEffect,write:denySideEffect,remove:denySideEffect},
     canUse:()=>false,canManage:()=>false,fetcher:denySideEffect},
   }})}:{})});
  const token=(await (await fetch(server.url+'/api/session-token')).json()).token;
  assert.equal(typeof token,'string');
  const post=async(action,body={},authenticated=true)=>{
   const r=await fetch(server.url+'/api/extensions/ai/'+action,{method:'POST',
    headers:{'content-type':'application/json',origin:server.url,...(authenticated?{'x-ws-token':token}:{})},
    body:JSON.stringify(body)});
   return {status:r.status,body:await r.json()};
  };
  await work({base,projects,post});
  assert.equal(readFileSync(config,'utf8'),original,'authorization read must not change workspace config');
 }finally{
  try{await server?.close();}finally{rmSync(base,{recursive:true,force:true});}
 }
}
const row=(letter,state)=>({projectId:`project-${letter.toLowerCase()}`,name:`Fixture ${letter}`,state});
const rows=(...projects)=>({status:200,body:{status:'ready',projects}});
const existing=(...projectIds)=>({status:200,body:{status:'ready',projectIds}});

test('AUTH02-C01 old chat list returns only currently usable AI-authorized projects',()=>fixture(async({post,projects,base})=>{
 assert.deepEqual(await post('projects'),existing('project-a','project-c'));
 renameSync(projects[2].rootDir,join(base,'old-c'));
 assert.deepEqual(await post('projects'),existing('project-a'));
}));

test('AUTH02-C02 absent AI host reports unavailable rather than an empty project list',()=>fixture(async({post})=>{
 assert.deepEqual(await post(lookup),{status:501,body:{status:'unavailable'}});
},{withAi:false}));

test('AUTH02-C03 existing host requires its session before handling the query',()=>fixture(async({post})=>{
 const r=await post(lookup,{},false);
 assert.equal(r.status,403);
 assert.equal(Object.hasOwn(r.body,'projects'),false);
}));

test('AUTH02-R01 read shows all three states and only the agreed public fields',()=>fixture(async({post,projects,base})=>{
 renameSync(projects[2].rootDir,join(base,'old-c'));
 assert.deepEqual(await post('projects'),existing('project-a'));
 assert.deepEqual(await post(lookup),rows(row('A','authorized'),row('B','not-authorized'),row('C','unavailable')));
}));

test('AUTH02-R02 replacing a directory does not transfer its previous AI authorization',()=>fixture(async({post,projects,base})=>{
 const before=await post(lookup);
 renameSync(projects[0].rootDir,join(base,'old-a'));mkdirSync(projects[0].rootDir);
 assert.deepEqual(await post('projects'),existing('project-c'));
 assert.deepEqual(before,rows(row('A','authorized'),row('B','not-authorized'),row('C','authorized')));
 assert.deepEqual(await post(lookup),rows(row('A','unavailable'),row('B','not-authorized'),row('C','authorized')));
}));

test('AUTH02-R03 read accepts an empty request only',()=>fixture(async({post})=>{
 assert.deepEqual(await post(lookup,{projectId:'project-a'}),{status:400,body:{status:'invalid'}});
}));
