import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
if(process.platform!=='win32'){process.stderr.write('Diagnostic native history requires Windows; no fallback.\n');process.exit(2);}
const cwd=join(dirname(fileURLToPath(import.meta.url)),'../packages/observability/native/windows');
const r=spawnSync('npx',['--yes','node-gyp@13.1.0','rebuild'],{cwd,stdio:'inherit',shell:true});
if(r.error)throw r.error;
process.exitCode=r.status??1;
