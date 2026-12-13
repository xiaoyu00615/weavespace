/** Optional double-click UI; delegates all version changes to the release manager. */
import {readFileSync,lstatSync,realpathSync} from 'node:fs';
import {dirname,join,isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {createReleaseManager,outsideInstall} from './manager.mjs';
import {launch,initializeReleaseAi} from './launcher.mjs';

async function main(){
 const control=dirname(fileURLToPath(import.meta.url)),file=join(control,'local-install.json');
 const stat=lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8192||realpathSync.native(file).toLowerCase()!==resolve(file).toLowerCase())throw Error('Invalid local-install.json');
 const cfg=JSON.parse(readFileSync(file,'utf8'));
 if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)||Object.keys(cfg).some(k=>!['root','store','aiConfig'].includes(k))||
  ![cfg.root,cfg.store].every(v=>typeof v==='string'&&isAbsolute(v))||
  (cfg.aiConfig!==undefined&&(typeof cfg.aiConfig!=='string'||!isAbsolute(cfg.aiConfig))))throw Error('Invalid local-install.json fields');
 outsideInstall(cfg.root,cfg.store);outsideInstall(cfg.root,control);
 const manager=createReleaseManager({root:cfg.root});
 const rl=createInterface({input:process.stdin,output:process.stdout});
 let run=false,initAi=false,ai=false;
 try{
  while(!run){
   const s=manager.status();
   console.log('\nWeaveSpace | '+s.channel+'\nCurrent: '+(s.current??'not installed')+'\n1. Start current version\n2. Check, update and start\n3. Roll back program version\n4. Initialize AI project authorization\n5. Start current version with approved AI\n0. Exit');
   if(s.channel==='preview')console.log('Preview channel: not a stable release.');
   const choice=(await rl.question('Select: ')).trim();
   if(choice==='0')break;
   if(choice==='1'){if(!s.current)console.log('Install a version first.');else run=true;continue;}
   if(choice==='4'||choice==='5'){
    if(!s.current){console.log('Install a version first.');continue;}
    if(cfg.aiConfig){console.log('Remove explicit legacy aiConfig from local-install.json before using approved AI.');continue;}
    if(choice==='4'){initAi=true;break;}
    ai=true;run=true;continue;
   }
   if(choice==='2'){
    try{
     const c=manager.check();console.log('Current: '+(c.current??'none')+'\nLatest: '+c.latest);
     if(!c.updateAvailable){console.log('Already current.');run=!!c.current;continue;}
     const answer=(await rl.question('Prepare and activate this exact commit? [y/N] ')).trim().toLowerCase();
     if(answer!=='y')continue;
     console.log(JSON.stringify(manager.update(c.latest)));run=true;
    }catch(e){console.error('Update not confirmed: '+e.message);}
    continue;
   }
   if(choice==='3'){
    if(!s.previous){console.log('No previous prepared version.');continue;}
    console.log('Program-only rollback to '+s.previous+'. Workspace data is NOT rolled back.');
    const answer=(await rl.question('Confirm data-format compatibility and rollback? [y/N] ')).trim().toLowerCase();
    if(answer==='y')try{console.log(JSON.stringify(manager.rollback()));}catch(e){console.error(e.message);}
    continue;
   }
   console.log('Unknown choice.');
  }
 }finally{rl.close();}
 if(initAi)await initializeReleaseAi({manager,root:cfg.root,store:cfg.store});
 else if(run)await launch({manager,...cfg,ai,openBrowser:true});
}
try{await main();}catch(e){console.error('WeaveSpace: '+e.message+'\nSee docs/09_本地启动与版本更新.md for initial configuration.');process.exitCode=1;}
