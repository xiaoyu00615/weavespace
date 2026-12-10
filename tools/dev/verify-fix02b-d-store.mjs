import { readFileSync } from 'node:fs';

const [logPath, exitText] = process.argv.slice(2);
if (!logPath || exitText === undefined) {
  console.error('Usage: node verify-fix02b-d-store.mjs <tap-log> <test-exit-code>');
  process.exit(2);
}
const runnerExit = Number(exitText);
const log = readFileSync(logPath, 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
const failures = [...log.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
const summary = {
  runnerExit,
  tests: /^# tests 20\s*$/m.test(log),
  pass: /^# pass 20\s*$/m.test(log),
  fail: /^# fail 0\s*$/m.test(log),
  skipped: /^# skipped 0\s*$/m.test(log),
  todo: /^# todo 0\s*$/m.test(log),
  failures,
};
console.log(JSON.stringify(summary));
if (runnerExit !== 0 || !summary.tests || !summary.pass || !summary.fail || !summary.skipped || !summary.todo || failures.length !== 0) {
  console.error('FIX-02B-D Store suite must be exactly 20/20 green; preserving this failure as evidence.');
  process.exit(1);
}
console.log('FIX-02B-D Store suite: exactly 20 tests passed with zero skips and zero failures.');
