#!/usr/bin/env node
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root=resolve('apps/shell');
const viteEntry=pathToFileURL(resolve(root,'node_modules/vite/dist/node/index.js')).href;
const {createServer}=await import(viteEntry);
const server=await createServer({
 root,
 configFile:resolve(root,'vite.config.ts'),
 server:{middlewareMode:true,hmr:false},
 appType:'custom',
 logLevel:'error',
});
try{
 const module=await server.ssrLoadModule('/src/capabilities/registry.ts');
 assert.equal(typeof module.createShellCapabilityRegistry,'function','Shell registry export must load');
 const registry=module.createShellCapabilityRegistry({aiAllowed:()=>false});
 await registry.start();
 const plugins=registry.list().map(p=>({pluginId:p.pluginId,status:p.status,capabilities:p.capabilities}));
 console.log(JSON.stringify({count:plugins.length,plugins},null,2));
 const expected=[
  'weavespace.markdown',
  'weavespace.plaintext',
  'weavespace.workspace-summary',
  'weavespace.dock-status',
  'weavespace.ai-chat',
  'weavespace.dsh-ai',
 ];
 assert.deepEqual(plugins.map(p=>p.pluginId).sort(),expected.sort(),'Shell registry must register all six built-in plugins, including AI Chat and DSH Agent');
 console.log('SHELL_PLUGIN_REGISTRY: PASS');
}finally{
 await server.close();
}
