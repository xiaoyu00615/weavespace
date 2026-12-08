import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
if(process.platform!=='win32'){process.stderr.write('AI native backend is Windows-only in this release candidate; refusing fallback.\n');process.exit(2);}
const here=dirname(fileURLToPath(import.meta.url));
const cwd=join(here,'../packages/storage/native/windows');
const r=spawnSync('npx',['--yes','node-gyp@10.3.1','rebuild'],{cwd,stdio:'inherit',shell:true});
if(r.error)throw r.error;
process.exitCode=r.status??1;
