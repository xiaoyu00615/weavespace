import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,rename,link} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {realpathSync} from 'node:fs';
import {createProjectPreviewController} from '../../apps/shell/src/state/project-preview.ts';
import {test} from 'node:test';
import {createLocalProvider} from '../../packages/storage/index.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {BINARY_PREVIEW_MAX_BYTES} from '../../packages/contracts/readonly-preview.ts';
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW9sAAAAASUVORK5CYII=','base64');
test('IMG-P01 bounded exact identity read preserves bytes and strict text gate',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ws-img-'));
 try{
  await writeFile(join(root,'a.png'),image);
  const p=createLocalProvider({rootDir:root});
  const id=await p.identityOf!('a.png');assert.ok(id);
  assert.deepEqual(Buffer.from(await p.readPreview!('a.png',id)),image);
  await assert.rejects(p.read('a.png'),{errorCode:'ERR_RESOURCE_NOT_TEXT'});
  await assert.rejects(p.readPreview!('../a.png',id));
  await mkdir(join(root,'.weavespace'));
  await writeFile(join(root,'.weavespace','a.png'),image);
  await assert.rejects(p.readPreview!('.weavespace/a.png',id),{errorCode:'ERR_PATH_RESERVED'});
  await link(join(root,'a.png'),join(root,'alias.png'));
  await assert.rejects(p.readPreview!('a.png',id),{errorCode:'ERR_PATH_OUTSIDE_ROOT'});
  await rm(join(root,'alias.png'));
  await rename(join(root,'a.png'),join(root,'old.png'));
  await writeFile(join(root,'a.png'),image);
  await assert.rejects(p.readPreview!('a.png',id),{errorCode:'ERR_ENTRY_SOURCE_CHANGED'});
  await writeFile(join(root,'big.png'),Buffer.alloc(BINARY_PREVIEW_MAX_BYTES+1));
  const big=await p.identityOf!('big.png');assert.ok(big);
  await assert.rejects(p.readPreview!('big.png',big),{errorCode:'ERR_PREVIEW_TOO_LARGE'});
  assert.deepEqual(await readFile(join(root,'old.png')),image);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('IMG-P02 real Host requires token, exact project/tree anchor and workspace identity',async()=>{
 const root=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-img-host-'));
 const a=join(root,'a'),b=join(root,'b');await mkdir(a);await mkdir(b);
 await writeFile(join(a,'a.png'),image);await writeFile(join(b,'a.png'),image);
 const server=await createShellServer({workspace:{version:1,projects:[{projectId:'project-a',name:'A',rootDir:a},{projectId:'project-b',name:'B',rootDir:b}]},port:0});
 try{
  const health=await (await fetch(server.url+'/api/health')).json() as {workspaceKey?:string};
  const tree=await (await fetch(server.url+'/api/tree?projectId=project-a')).json() as {entries?:{name:string}[];anchors?:Record<string,string>};
  const {token}=await (await fetch(server.url+'/api/session-token')).json() as {token?:string};
  assert.equal(typeof health.workspaceKey,'string');assert.ok(token);
  assert.ok(tree.entries?.some((x:{name:string})=>x.name==='a.png'),JSON.stringify(tree));
  const anchor=tree.anchors?.['a.png'];assert.match(anchor??'',/^[a-f0-9]{32}$/);
  const input={projectId:'project-a',path:'a.png',anchor,workspaceKey:health.workspaceKey};
  const request=(data:object,t=token)=>fetch(server.url+'/api/readonly-preview',{method:'POST',headers:{'content-type':'application/json','x-ws-token':t},body:JSON.stringify(data)});
  assert.equal((await request(input,'invalid')).status,403);
  assert.equal((await request({...input,projectId:'project-b'})).status,409);
  assert.equal((await request({...input,path:'../a.png'})).status,400);
  assert.equal((await request({...input,workspaceKey:'stale'})).status,400);
  const response=await request(input);
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('content-type'),'application/octet-stream');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),image);
  await rename(join(a,'a.png'),join(a,'old.png'));await writeFile(join(a,'a.png'),image);
  assert.equal((await request(input)).status,409);
  assert.deepEqual(await readFile(join(a,'old.png')),image);
 }finally{await server.close();await rm(root,{recursive:true,force:true});}
});

test('IMG-P03 stale, canceled, and disabled preview operations cannot publish bytes',async()=>{
  let allowed=true;
  const pending: Array<{resolve:(bytes:Uint8Array)=>void;signal:AbortSignal}>=[];
  const controller=createProjectPreviewController((_target,signal)=>new Promise(resolve=>pending.push({resolve,signal})),()=>allowed);
  const target={projectId:'a',workspaceKey:'key',path:'a.png',anchor:'anchor',extension:'.png'};
  const first=controller.open(target);
  const second=controller.open({...target,path:'b.png'});
  assert.equal(pending[0].signal.aborted,true);
  pending[0].resolve(new Uint8Array([1]));await first;
  assert.equal(controller.getState()?.target.path,'b.png');
  assert.equal(controller.getState()?.status,'loading');
  allowed=false;controller.invalidate();
  assert.equal(pending[1].signal.aborted,true);
  pending[1].resolve(new Uint8Array([2]));await second;
  assert.equal(controller.getState(),null);
  await controller.open(target);assert.equal(pending.length,2);
  allowed=true;const third=controller.open(target);
  pending[2].resolve(new Uint8Array([3]));await third;
  assert.deepEqual(controller.getState()?.bytes,new Uint8Array([3]));
  controller.close();assert.equal(controller.getState(),null);
});
