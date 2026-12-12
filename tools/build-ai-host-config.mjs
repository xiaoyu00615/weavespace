import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseConfig} from '../apps/server/src/store/config.ts';
import {CONFIG_FILE,LOCK_FILE} from '../apps/server/src/store/io.ts';
import {inspectProjectRoot} from '../packages/project-registry/root-status.ts';
import {parseAiCatalog} from '../packages/contracts/ai-model-catalog.ts';
const ROOT_TOKEN_RE=/^\d+:\d+:\d+$/;
function readStore(storeDir){
 const dir=resolve(storeDir);
 if(existsSync(join(dir,LOCK_FILE)))throw Error('Host 正在使用该 workspace-store；请先正常关闭 Host，再生成 AI 配置。');
 let raw;
 try{raw=readFileSync(join(dir,CONFIG_FILE),'utf8');}catch{throw Error('无法读取 workspace.json；请检查 workspace-store 路径。');}
 const parsed=parseConfig(raw);
 if(!parsed)throw Error('workspace.json 校验失败；拒绝从损坏或不完整的项目配置生成 AI 授权。');
 return {dir,state:parsed.state};
}
function projectEligibilityReason(project){
 if(project.grantSource!=='os-dialog')return 'grant-source-not-os-dialog';
 if(typeof project.grantedAt!=='string'||project.grantedAt===''||
    typeof project.canonicalRoot!=='string'||project.canonicalRoot===''||
    typeof project.rootToken!=='string'||!ROOT_TOKEN_RE.test(project.rootToken))
  return 'grant-proof-incomplete';
 let current;
 try{current=inspectProjectRoot(project.rootDir);}catch{return 'root-unavailable';}
 if(current.status!=='READY')return 'root-unavailable';
 if(current.canonicalRoot!==project.canonicalRoot)return 'canonical-root-mismatch';
 if(current.rootToken!==project.rootToken)return 'root-token-mismatch';
 return undefined;
}
export function inspectAiProjects(storeDir){
 const {state}=readStore(storeDir),eligible=[],skipped=[];
 for(const p of state.projects){
  const reason=projectEligibilityReason(p);
  if(reason){skipped.push({projectId:p.projectId,name:p.name,reason});continue;}
  eligible.push({projectId:p.projectId,name:p.name});
 }
 return {eligible,skipped};
}
function validateCatalog(raw,allowEmpty=false){
 if(!Array.isArray(raw)||(!allowEmpty&&raw.length===0)||raw.length>32)throw Error('模型目录必须包含 1–32 个模型配置，空目录须显式选择。');
 try{return parseAiCatalog(raw);}catch{throw Error('模型目录格式无效；请检查 ID、名称、模型和 HTTPS /chat/completions 地址。');}
}
export function buildAiHostConfig({storeDir,projectIds=[],all=false,catalog,allowEmpty=false,allowNoProjects=false}){
 if(all&&projectIds.length)throw Error('--all 与 --project-id 不能同时使用。');
 if(!all&&(!Array.isArray(projectIds)||projectIds.length===0&&!allowNoProjects))throw Error('必须显式提供 --project-id，或显式使用 --all。');
 const {state}=readStore(storeDir),eligible=new Map();
 for(const p of state.projects)if(!projectEligibilityReason(p))eligible.set(p.projectId,p);
 let selected;
 if(all)selected=[...eligible.values()];
 else{
  const seen=new Set();selected=[];
  for(const id of projectIds){
   if(typeof id!=='string'||!id||seen.has(id))throw Error('projectId 无效或重复。');
   seen.add(id);const p=eligible.get(id);
   if(!p)throw Error('所选项目不存在、不是本机目录选择器授权，或缺少精确根身份：'+id);
   selected.push(p);
  }
 }
 if(selected.length===0&&!allowNoProjects)throw Error('没有可授权的项目；需要先通过本机目录选择器添加项目。');
 return {version:1,projects:selected.map(p=>({projectId:p.projectId,rootToken:p.rootToken})),catalog:validateCatalog(catalog,allowEmpty)};
}
export function writeAiHostConfig({storeDir,config,outputPath,overwrite=false}){
 const target=resolve(outputPath??join(resolve(storeDir),'ai-host-config.json'));
 if(existsSync(target)&&!overwrite)throw Error('AI Host 配置文件已存在；如确认覆盖，请显式传入 --overwrite。');
 writeFileSync(target,JSON.stringify(config,null,2)+'\n',{encoding:'utf8',flag:overwrite?'w':'wx',mode:0o600});
 return target;
}
function usage(){return [
 '用法：',
 '  node --experimental-strip-types tools/build-ai-host-config.mjs --store <dir> --list',
 '  node --experimental-strip-types tools/build-ai-host-config.mjs --store <dir> --catalog <file> --project-id <id> [--project-id <id>...]',
 '  node --experimental-strip-types tools/build-ai-host-config.mjs --store <dir> --catalog <file> --all',
 '  node --experimental-strip-types tools/build-ai-host-config.mjs --store <dir> --empty-catalog --project-id <id>',
 '选项：--output <file>（默认写入 store/ai-host-config.json）、--overwrite、--help',
 '--all 只包含 grantSource=os-dialog、完整授权凭据齐备且当前磁盘根身份与授权记录一致的项目；不会自动包含其它项目。',
 ].join('\n');}
function parseArgs(argv){
 const out={projectIds:[],all:false,list:false,overwrite:false};
 for(let i=0;i<argv.length;i++){
  const a=argv[i],next=()=>{if(!argv[i+1]||argv[i+1].startsWith('--'))throw Error('选项缺少值：'+a);return argv[++i];};
  if(a==='--store')out.storeDir=next();
  else if(a==='--catalog')out.catalogFile=next();
  else if(a==='--empty-catalog')out.emptyCatalog=true;
  else if(a==='--project-id')out.projectIds.push(next());
  else if(a==='--output')out.outputPath=next();
  else if(a==='--all')out.all=true;
  else if(a==='--list')out.list=true;
  else if(a==='--overwrite')out.overwrite=true;
  else if(a==='--help'||a==='-h')out.help=true;
  else throw Error('未知选项：'+a);
 }
 return out;
}
function main(){
 const args=parseArgs(process.argv.slice(2));
 if(args.help){process.stdout.write(usage()+'\n');return;}
 if(!args.storeDir)throw Error('必须提供 --store。');
 if(args.list){process.stdout.write(JSON.stringify(inspectAiProjects(args.storeDir),null,2)+'\n');return;}
 if(!!args.catalogFile===!!args.emptyCatalog)throw Error('必须且只能指定 --catalog 或 --empty-catalog。');
 const catalog=args.emptyCatalog?[]:JSON.parse(readFileSync(resolve(args.catalogFile),'utf8'));
 const config=buildAiHostConfig({storeDir:args.storeDir,projectIds:args.projectIds,all:args.all,catalog,allowEmpty:args.emptyCatalog===true});
 const output=writeAiHostConfig({storeDir:args.storeDir,config,outputPath:args.outputPath,overwrite:args.overwrite});
 process.stdout.write('AI Host 配置已生成：'+output+'\n');
 process.stdout.write('授权项目：'+config.projects.map(p=>p.projectId).join(', ')+'\n');
 process.stdout.write('模型数量：'+config.catalog.length+'；此文件不包含 API Key。\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{main();}catch(error){process.stderr.write(String(error&&error.message?error.message:error)+'\n');process.exitCode=2;}
}
