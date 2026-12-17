// Inert Windows HANDLE fixture: one owned marker, optional heartbeat, no shell,
// network, command execution, project files, or parent IPC.
const fs=require('node:fs');
const path=require('node:path');
const [marker,mode]=process.argv.slice(2);
if(process.argv.length!==4||!marker||!path.isAbsolute(marker)||!['exit','hold'].includes(mode))process.exit(2);
fs.writeFileSync(marker,'started\n',{flag:'wx'});
if(mode==='hold')setInterval(()=>fs.appendFileSync(marker,'tick\n'),100);
