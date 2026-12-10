// UI-F04-02 Dock: require the actual complete original runner, exact suite names and exception markers.
import {readFileSync,readdirSync} from 'node:fs';
const mode='p0'; const [path,exitText]=process.argv.slice(2);
if(!['p0','focused','supplement'].includes(mode)||!path||!/^\d+$/.test(exitText??''))throw Error('Usage: verify-ai-f02-pre-owner.mjs p0|focused|supplement log native-exit');
const log=readFileSync(path,'utf8').replace(/\u001b\[[0-9;]*m/g,'').replace(/\r/g,'');
const one=key=>{const m=[...log.matchAll(new RegExp('^# '+key+' (\\d+)\\s*$','gm'))];if(m.length!==1)throw Error(key+': expected one TAP summary');return Number(m[0][1]);};
const result={mode,runnerExit:Number(exitText),tests:one('tests'),pass:one('pass'),fail:one('fail'),cancelled:one('cancelled'),skipped:one('skipped'),todo:one('todo')};
const expected=mode==='p0'?2814:mode==='focused'?246:4;
const exceptions=log.split('\n').filter(x=>/^(?:ok|not ok) \d+ - .* # (?:SKIP|TODO)\b/.test(x)).map(x=>x.replace(/^(?:ok|not ok) \d+ - /,''));
let suiteMatch=true;
if(mode==='p0'){
  const headers=[...log.matchAll(/^\[p0\] runId=(\d+) suites=(\d+)\s*$/gm)];
  const loaded=[...log.matchAll(/^\[p0\] loading (.+\.test\.ts)\s*$/gm)].map(x=>x[1]);
  const disk=readdirSync('tests/suites').filter(x=>x.endsWith('.test.ts')).sort();
  suiteMatch=headers.length===1&&Number(headers[0][2])===162&&disk.length===162&&loaded.length===162&&new Set(loaded).size===162&&JSON.stringify(loaded)===JSON.stringify(disk);
  Object.assign(result,{suitesDiscovered:headers.length===1?Number(headers[0][2]):null,suitesLoaded:loaded.length,uniqueSuitesLoaded:new Set(loaded).size,suiteMatch});
}
const expectedExceptions=[
 'T3B-F1 R7 §4.4 步骤 0c（隔离期单调写）尚未实现，依赖 TASK-1 修改 + TASK-7 # TODO',
 'S4R2-08 stat 遇到 EACCES：必须抛 ERR_PERMISSION_DENIED # SKIP NOT_RUN: 需要修改临时文件 ACL（EPERM/EACCES），未获本轮授权',
 'C-04 POSIX：删除并重建同名文件后 ino 改变，身份可判别 # SKIP 仅在 POSIX 上验证 ino 语义',
];
const exceptionMatch=JSON.stringify(exceptions.sort())===JSON.stringify((mode==='p0'?expectedExceptions:[]).sort());
console.log(JSON.stringify({...result,exceptions,exceptionMatch}));
if(result.runnerExit!==0||result.tests!==expected||result.fail!==0||result.cancelled!==0||result.skipped!==(mode==='p0'?2:0)||result.todo!==(mode==='p0'?1:0)||result.pass!==expected-(mode==='p0'?3:0)||!suiteMatch||!exceptionMatch)throw Error('AI-F02-PRE-OWNER gate failed; preserve original native log and exit');
console.log('AI-F02-PRE-OWNER '+mode+' PASS');
