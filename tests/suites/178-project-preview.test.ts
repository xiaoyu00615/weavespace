import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,rename,link} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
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
 const root=await mkdtemp(join(tmpdir(),'ws-img-host-'));
 const a=join(root,'a'),b=join(root,'b');await mkdir(a);await mkdir(b);
 await writeFile(join(a,'a.png'),image);await writeFile(join(b,'a.png'),image);
 const server=await createShellServer({workspace:{version:1,projects:[{projectId:'project-a',name:'A',rootDir:a},{projectId:'project-b',name:'B',rootDir:b}]},port:0});
 try{
  const health=await (await fetch(server.url+'/api/health')).json();
  const tree=await (await fetch(server.url+'/api/tree?projectId=project-a')).json();
  const token=(await (await fetch(server.url+'/api/session-token')).json()).token;
  const entry=(tree.entries??tree.nodes??[]).find((x:{name:string})=>x.name==='a.png');
  assert.ok(entry?.anchor,JSON.stringify(tree));
  const input={projectId:'project-a',path:'a.png',anchor:entry.anchor,workspaceKey:health.workspaceKey};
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
