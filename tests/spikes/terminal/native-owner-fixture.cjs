// Synthetic private IPC worker, no shell, user files, commands or network.
const mode=process.argv[2];
if(!process.send||!['ready','early-exit','wait','bad-ready','natural-exit'].includes(mode))process.exit(2);
if(mode==='early-exit')process.exit(17);
let admitted=false;
process.once('disconnect',()=>process.exit(0));
process.on('message',message=>{
  if(admitted||!message||typeof message!=='object'||Object.keys(message).length!==1||message.kind!=='go')process.exit(3);
  admitted=true;
  if(mode==='wait')return;
  if(mode==='bad-ready'){process.send({kind:'ready',unexpected:true});return;}
  process.send({kind:'ready'},()=>{if(mode==='natural-exit')setTimeout(()=>process.exit(0),500);});
});
