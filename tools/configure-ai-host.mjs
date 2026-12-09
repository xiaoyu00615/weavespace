#!/usr/bin/env node
import {randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,lstatSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseConfig} from '../apps/server/src/store/config.ts';
import {parseAiStartupConfig} from '../apps/server/src/ai-startup.ts';

const USAGE=[
 'WeaveSpace AI Host 配置工具',
 '列出可授权项目:',
 '  npm run configure:ai -- --store <workspace-store> --list-projects',
 '添加/更新一个模型配置并明确授权一个项目:',
 '  npm run configure:ai -- --store <workspace-store> --project <project-id> --profile-id <id> --label <name> --model <model> --endpoint <https-url>',
 '说明: 不接受 API Key 参数；API Key 在 AI Chat 设置中写入 Windows Credential Manager。',
].join('\\n');

function parseArgs(argv){
 const values=new Map();let listProjects=false,help=false;
 const allowed=new Set(['--store','--project','--profile-id','--label','--model','--endpoint']);
 for(let i=0;i<argv.length;i++){
  const key=argv[i];
  if(key==='--help'){help=true;continue;}
  if(key==='--list-projects'){if(listProjects)throw Error('duplicate --list-projects');listProjects=true;continue;}
  if(!allowed.has(key))throw Error('unknown option: '+key);
  const value=argv[++i];
  if(value===undefined||!value||value.startsWith('--'))throw Error('missing value for '+key);
  if(values.has(key))throw Error('duplicate option: '+key);
  values.set(key,value);
 }
 return {values,listProjects,help};
}
function atomicWrite(path,dir,content){
 const temp=join(dir,'.ai-host-'+randomUUID()+'.tmp');let fd;
 try{
  fd=openSync(temp,'wx',0o600);
  writeFileSync(fd,content,'utf8');
  fsyncSync(fd);
  closeSync(fd);fd=undefined;
  renameSync(temp,path);
 }catch(err){
  if(fd!==undefined){try{closeSync(fd);}catch{}}
  try{unlinkSync(temp);}catch{}
  throw err;
 }
}
function readExisting(path){
 try{
  const stat=lstatSync(path);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<=0||stat.size>65536)throw Error('existing ai-host.json is not a safe regular file');
  return parseAiStartupConfig(readFileSync(path,'utf8'));
 }catch(err){
  if(err&&typeof err==='object'&&'code' in err&&err.code==='ENOENT')
   return parseAiStartupConfig('{"version":1,"projects":[],"catalog":[]}');
  throw err;
 }
}
function main(){
 const {values,listProjects,help}=parseArgs(process.argv.slice(2));
 if(help){process.stdout.write(USAGE+'\\n');return;}
 const storeRaw=values.get('--store');
 if(!storeRaw)throw Error('--store is required');
 if(listProjects&&values.size!==1)throw Error('--list-projects cannot be combined with profile options');
 const storeDir=resolve(storeRaw);
 const storeStat=lstatSync(storeDir);
 if(!storeStat.isDirectory())throw Error('workspace-store is not a directory');
 const workspacePath=join(storeDir,'workspace.json');
 const workspaceStat=lstatSync(workspacePath);
 if(!workspaceStat.isFile()||workspaceStat.isSymbolicLink()||workspaceStat.size<=0)throw Error('workspace.json is not a safe regular file');
 const parsed=parseConfig(readFileSync(workspacePath,'utf8'));
 if(!parsed)throw Error('workspace.json is invalid or unavailable');
 const projects=parsed.state.projects;
 if(listProjects){
  process.stdout.write(JSON.stringify(projects.map(p=>({projectId:p.projectId,name:p.name})),null,2)+'\\n');
  return;
 }
 for(const key of ['--project','--profile-id','--label','--model','--endpoint'])if(!values.has(key))throw Error(key+' is required');
 const projectId=values.get('--project');
 const project=projects.find(p=>p.projectId===projectId);
 if(!project)throw Error('project id not found in workspace.json');
 if(typeof project.rootToken!=='string'||!/^[0-9]+:[0-9]+:[0-9]+$/.test(project.rootToken))throw Error('project root identity is unavailable; refusing to grant AI access');
 const profileInput={id:values.get('--profile-id'),label:values.get('--label'),model:values.get('--model'),endpoint:values.get('--endpoint')};
 const validated=parseAiStartupConfig(JSON.stringify({version:1,projects:[{projectId,rootToken:project.rootToken}],catalog:[profileInput]}));
 const profile=validated.catalog[0];
 const configPath=join(storeDir,'ai-host.json');
 const existing=readExisting(configPath);
 const oldProject=existing.projects.find(p=>p.projectId===projectId);
 if(oldProject&&oldProject.rootToken!==project.rootToken)throw Error('project root identity changed; refusing to rebind existing AI consent');
 const oldProfile=existing.catalog.find(p=>p.id===profile.id);
 if(oldProfile&&oldProfile.endpoint!==profile.endpoint)throw Error('profile endpoint changed; choose a new profile id to avoid reusing an old credential');
 const nextProjects=[...existing.projects.filter(p=>p.projectId!==projectId),{projectId,rootToken:project.rootToken}]
  .sort((a,b)=>a.projectId.localeCompare(b.projectId));
 const nextCatalog=[...existing.catalog.filter(p=>p.id!==profile.id),profile]
  .sort((a,b)=>a.id.localeCompare(b.id));
 const next=parseAiStartupConfig(JSON.stringify({version:1,projects:nextProjects,catalog:nextCatalog}));
 atomicWrite(configPath,storeDir,JSON.stringify(next,null,2)+'\\n');
 process.stdout.write('AI Host config saved.\\n');
 process.stdout.write('Enabled project: '+projectId+'\\n');
 process.stdout.write('Configured model profile: '+profile.id+' ('+profile.label+')\\n');
 process.stdout.write('Restart Host. Enter the API key in AI Chat > Settings; it is stored in Windows Credential Manager.\\n');
}
try{main();}catch(err){
 process.stderr.write('[ai-config] '+(err instanceof Error?err.message:'configuration failed')+'\\n');
 process.exitCode=1;
}
