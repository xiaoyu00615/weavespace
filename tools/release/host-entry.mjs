/**
 * Private parent/child startup adapter, not a network endpoint.
 * Reuses the selected release's production main.ts and existing close handler.
 */
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
if(typeof process.send!=='function'||!process.connected)throw Error('Launcher IPC required');
const entry=resolve(process.argv[2]);
process.argv=[process.execPath,entry,...process.argv.slice(3)];
let ready=false,requested=false,delivered=false;
function stop(){
 requested=true;
 if(ready&&!delivered){delivered=true;process.emit('SIGTERM','SIGTERM');}
}
process.on('message',message=>{if(message==='ws-release:shutdown')stop();});
process.on('disconnect',stop);
// Queue an early console interrupt until the production shutdown handler exists.
process.on('SIGINT',()=>{if(!ready)requested=true;});
await import(pathToFileURL(entry).href);
ready=true;
if(requested||!process.connected)stop();
else process.send('ws-release:ready',err=>{if(err)stop();});
