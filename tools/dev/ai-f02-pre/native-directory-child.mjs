// A separate process attempts ordinary rename or exclusive create; never recursively touches targets.
import {renameSync,openSync,closeSync,writeSync,fsyncSync} from 'node:fs';
const [op,a,b]=process.argv.slice(2);
let result;
try{
 if(op==='rename')renameSync(a,b);
 else if(op==='create'){
   const fd=openSync(a,'wx');
   try{writeSync(fd,Buffer.from('synthetic segment\n'));fsyncSync(fd);}finally{closeSync(fd);}
 }else throw Error('unknown operation');
 result={op,ok:true};
}catch(e){result={op,ok:false,code:e.code??'UNKNOWN'};}
console.log(JSON.stringify(result));
