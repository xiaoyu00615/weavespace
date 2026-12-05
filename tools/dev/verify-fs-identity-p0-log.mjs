import { readFileSync } from 'node:fs';

const [logPath, exitText] = process.argv.slice(2);
if (!logPath || exitText === undefined) {
  console.error('Usage: node verify-fs-identity-p0-log.mjs <tap-log> <runner-exit-code>');
  process.exit(2);
}
const runnerExit = Number(exitText);
const log = readFileSync(logPath, 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
function lastCount(label) {
  const rows = [...log.matchAll(new RegExp('^# ' + label + ' (\\d+)\\s*$', 'gm'))];
  return rows.length ? Number(rows[rows.length - 1][1]) : null;
}
const summary = {
  runnerExit, tests: lastCount('tests'), pass: lastCount('pass'), fail: lastCount('fail'),
  cancelled: lastCount('cancelled') ?? 0, skipped: lastCount('skipped') ?? 0, todo: lastCount('todo') ?? 0,
};
const notOk = log.split(/\r?\n/).filter((line) => line.startsWith('not ok '));
const accounted = summary.pass !== null && summary.fail !== null &&
  summary.pass + summary.fail + summary.cancelled + summary.skipped + summary.todo === summary.tests;
const valid = runnerExit === 0 && summary.tests > 0 && summary.fail === 0 &&
  summary.cancelled === 0 && accounted && notOk.length === 0;
console.log(JSON.stringify({ ...summary, notOk: notOk.length, accounted, result: valid ? 'PASS' : 'FAIL' }));
if (!valid) {
  console.error('Full P0 run failed; this run remains recorded and must not be masked by later passes.');
  process.exit(1);
}
