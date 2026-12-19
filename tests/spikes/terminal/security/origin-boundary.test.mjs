import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProjectRoot } from '../../../../packages/project-registry/root-status.ts';
import { serializeConfig } from '../../../../apps/server/src/store/config.ts';
import { createShellServer } from '../../../../apps/server/src/server.ts';

test('Host extension route enforces loopback Origin + session token, but token is not plugin identity', async () => {
  const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-terminal-origin-'));
  const store=join(base,'store'),projectDir=join(base,'project');
  mkdirSync(store);mkdirSync(projectDir);writeFileSync(join(projectDir,'doc.md'),'fixture');
  const info=inspectProjectRoot(projectDir);assert.equal(info.status,'READY');
  writeFileSync(join(store,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:['project-a'],revoked:[],projects:[{projectId:'project-a',name:'Fixture',rootDir:projectDir,canonicalRoot:info.canonicalRoot,rootToken:info.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'}],hidden:[],trash:[],metadata:[]}));
  const calls=[];
  const server=await createShellServer({
    port:0,
    managedStore:{dir:store,picker:{pick:async()=>null}},
    createLocalExtension:()=>({
      async handlePost(path,body,request){
        calls.push({
          path,body,clientKey:request.clientKey,
          authorized:request.isAuthorized(),
          hasPluginId:Object.hasOwn(request,'pluginId')
        });
        return {httpStatus:200,body:{status:'accepted'}};
      }
    })
  });
  try{
    const origin=new URL(server.url).origin;
    assert.match(origin,/^http:\/\/127\.0\.0\.1:/);
    const tokenResponse=await fetch(new URL('/api/session-token',server.url),{
      headers:{origin}
    });
    assert.equal(tokenResponse.status,200);
    const tokenBody=await tokenResponse.json();
    assert.equal(typeof tokenBody.token,'string');
    assert.ok(tokenBody.token.length>=32);

    const post=async(headers,body={profileId:'powershell-5.1'})=>fetch(
      new URL('/api/extensions/terminal/create',server.url),
      {method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)}
    );
    const accepted=await post({'x-ws-token':tokenBody.token,origin,'sec-fetch-site':'same-origin'});
    assert.equal(accepted.status,200);
    assert.deepEqual(await accepted.json(),{status:'accepted'});
    assert.equal(calls.length,1);
    assert.equal(calls[0].path,'/api/extensions/terminal/create');
    assert.equal(calls[0].authorized,true);
    assert.equal(calls[0].hasPluginId,false);
    assert.equal(calls[0].clientKey,createHash('sha256').update(tokenBody.token).digest('hex'));

    const second=await post({'x-ws-token':tokenBody.token,origin,'sec-fetch-site':'same-origin'});
    assert.equal(second.status,200);
    assert.equal(calls[1].clientKey,calls[0].clientKey);

    const before=calls.length;
    for(const headers of [
      {'x-ws-token':tokenBody.token,origin:'https://evil.example','sec-fetch-site':'cross-site'},
      {'x-ws-token':tokenBody.token,origin:'null','sec-fetch-site':'cross-site'},
      {'x-ws-token':tokenBody.token,'sec-fetch-site':'same-origin'},
      {origin,'sec-fetch-site':'same-origin'},
      {'x-ws-token':'not-a-real-token',origin,'sec-fetch-site':'same-origin'},
      {'x-ws-token':tokenBody.token,origin,'sec-fetch-site':'cross-site'}
    ]){
      const denied=await post(headers);
      assert.equal(denied.status,403,JSON.stringify(headers));
    }
    assert.equal(calls.length,before,'denied requests must not reach the extension');

    const evilToken=await fetch(new URL('/api/session-token',server.url),{
      headers:{origin:'https://evil.example'}
    });
    assert.equal(evilToken.status,403);
    assert.equal(evilToken.headers.get('access-control-allow-origin'),null);
    assert.equal(tokenResponse.headers.get('access-control-allow-origin'),null);
  }finally{
    await server.close();
    rmSync(base,{recursive:true,force:true});
  }
});
