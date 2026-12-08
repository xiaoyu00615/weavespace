import { readFileSync, readdirSync } from 'node:fs';

const [path, exitText] = process.argv.slice(2);
if (!path || !/^\d+$/.test(exitText ?? '')) throw Error('Usage: verify-uif04-r4-01.mjs log native-exit');
const log = readFileSync(path, 'utf8').replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '');
const one = key => {
  const matches = [...log.matchAll(new RegExp('^# ' + key + ' (\\d+)\\s*$', 'gm'))];
  if (matches.length !== 1) throw Error(key + ': expected one TAP summary');
  return Number(matches[0][1]);
};
const result = {
  runnerExit: Number(exitText),
  tests: one('tests'),
  pass: one('pass'),
  fail: one('fail'),
  cancelled: one('cancelled'),
  skipped: one('skipped'),
  todo: one('todo'),
};
const headers = [...log.matchAll(/^\[p0\] runId=(\d+) suites=(\d+)\s*$/gm)];
const loaded = [...log.matchAll(/^\[p0\] loading (.+\.test\.ts)\s*$/gm)].map(x => x[1]);
const disk = readdirSync('tests/suites').filter(x => x.endsWith('.test.ts')).sort();
result.suitesDiscovered = headers.length === 1 ? Number(headers[0][2]) : null;
result.suitesLoaded = loaded.length;
result.uniqueSuitesLoaded = new Set(loaded).size;
result.suiteMatch = headers.length === 1 && Number(headers[0][2]) === 155
  && disk.length === 155 && loaded.length === 155
  && new Set(loaded).size === 155 && JSON.stringify(loaded) === JSON.stringify(disk);
const exceptions = log.split('\n')
  .filter(x => /^(?:ok|not ok) \d+ - .* # (?:SKIP|TODO)\b/.test(x))
  .map(x => x.replace(/^(?:ok|not ok) \d+ - /, ''));
const expectedExceptions = [
  'T3B-F1 R7 §4.4 步骤 0c（隔离期单调写）尚未实现，依赖 TASK-1 修改 + TASK-7 # TODO',
  'S4R2-08 stat 遇到 EACCES：必须抛 ERR_PERMISSION_DENIED # SKIP NOT_RUN: 需要修改临时文件 ACL（EPERM/EACCES），未获本轮授权',
  'C-04 POSIX：删除并重建同名文件后 ino 改变，身份可判别 # SKIP 仅在 POSIX 上验证 ino 语义',
];
result.exceptionMatch = JSON.stringify(exceptions.sort()) === JSON.stringify(expectedExceptions.sort());
const palette = [...log.matchAll(/^(?:ok|not ok) \d+ - F04-P0[1-9]\b.*$/gm)].map(x => x[0]);
result.paletteTests = palette.length;
result.paletteAllPass = palette.length === 9 && palette.every(x => x.startsWith('ok '));
console.log(JSON.stringify({ ...result, exceptions, palette }, null, 2));
if (result.runnerExit !== 0 || result.tests !== 2756 || result.pass !== 2753 || result.fail !== 0
  || result.cancelled !== 0 || result.skipped !== 2 || result.todo !== 1
  || !result.suiteMatch || !result.exceptionMatch || !result.paletteAllPass) {
  throw Error('R4-01 full P0 gate failed; preserve native log and exit');
}
console.log('UI-F04-01 R4-01 full P0 PASS');
