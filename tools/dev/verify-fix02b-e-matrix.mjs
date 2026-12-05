import { readFileSync } from 'node:fs';

const [logPath, expectedText, exitText, label = 'E compatibility suite'] = process.argv.slice(2);
if (!logPath || expectedText === undefined || exitText === undefined) {
  console.error('Usage: node verify-fix02b-e-matrix.mjs <tap-log> <expected-tests> <runner-exit> <label>');
  process.exit(2);
}
const expected = Number(expectedText);
const runnerExit = Number(exitText);
const log = readFileSync(logPath, 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
const failures = [...log.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
const count = (pattern) => { const match = log.match(pattern); return match ? Number(match[1]) : null; };
const summary = {
  label,
  runnerExit,
  tests: count(/^# tests (\d+)\s*$/m),
  pass: count(/^# pass (\d+)\s*$/m),
  fail: count(/^# fail (\d+)\s*$/m),
  skipped: count(/^# skipped (\d+)\s*$/m),
  todo: count(/^# todo (\d+)\s*$/m),
  failures,
};
console.log(JSON.stringify(summary));
if (runnerExit !== 0 || summary.tests !== expected || summary.pass !== expected || summary.fail !== 0 || summary.skipped !== 0 || summary.todo !== 0 || failures.length !== 0) {
  console.error(`${label}: expected exactly ${expected}/${expected}, zero failures/skips/TODOs; preserve this failure as evidence.`);
  process.exit(1);
}
console.log(`${label}: exactly ${expected}/${expected} PASS; zero failures/skips/TODOs.`);
