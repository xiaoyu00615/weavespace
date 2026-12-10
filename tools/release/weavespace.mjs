#!/usr/bin/env node
import {createReleaseManager} from './manager.mjs';
import {launch} from './launcher.mjs';
const usage='Commands: init --root <empty-directory> --channel stable|preview; status/check --root <directory>; update --root <directory> --sha <full-approved-SHA>; rollback --root <directory> --confirm-compatible; launch --root <directory> --store <external-directory> [--ai-config <external-file>]';
function parse(argv){
 const [action,...rest]=argv;
 const allowed={init:['root','channel'],status:['root'],check:['root'],update:['root','sha'],rollback:['root','confirm-compatible'],launch:['root','store','ai-config']};
 if(!Object.hasOwn(allowed,action))throw Error(usage);
 const o={};
 for(let i=0;i<rest.length;i++){
  const key=rest[i].startsWith('--')?rest[i].slice(2):'';
  if(!allowed[action].includes(key)||Object.hasOwn(o,key))throw Error('Unknown or repeated option');
  if(key==='confirm-compatible')o[key]=true;
  else{const v=rest[++i];if(!v||v.startsWith('--'))throw Error('Missing option value');o[key]=v;}
 }
 if(!o.root)throw Error('--root is required');
 return {action,o};
}
try{
 if(process.argv.includes('--help'))console.log(usage);
 else{
  const {action,o}=parse(process.argv.slice(2)),manager=createReleaseManager({root:o.root});
  if(action==='init'){manager.init(o.channel);console.log(JSON.stringify(manager.status()));}
  else if(action==='status')console.log(JSON.stringify(manager.status()));
  else if(action==='check')console.log(JSON.stringify(manager.check()));
  else if(action==='update')console.log(JSON.stringify(manager.update(o.sha)));
  else if(action==='rollback'){if(!o['confirm-compatible'])throw Error('Confirm workspace schema compatibility before rollback');console.log(JSON.stringify(manager.rollback()));}
  else{if(!o.store)throw Error('--store is required');await launch({manager,root:o.root,store:o.store,aiConfig:o['ai-config']});}
 }
}catch(e){console.error('WeaveSpace release operation refused: '+(e?.message??'unknown error'));process.exitCode=1;}
