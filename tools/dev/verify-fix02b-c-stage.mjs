import { readFileSync } from 'node:fs';

const [logPath, exitText] = process.argv.slice(2);
if (!logPath || exitText === undefined) {
  console.error('Usage: node verify-fix02b-c-stage.mjs <tap-log> <test-exit-code>');
  process.exit(2);
}
const runnerExit = Number(exitText);
const log = readFileSync(logPath, 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
const failures = [...log.matchAll(/^not ok \d+ - (A\d+) /gm)].map((m) => m[1]).sort();
const expected = ['A13', 'A15', 'A17', 'A18'];
const pass = /^# pass 21\s*$/m.test(log);
const fail = /^# fail 4\s*$/m.test(log);
const actualKey = failures.join(',');
const expectedKey = expected.join(',');
const summary = { runnerExit, pass, fail, failures, expected, failureCount: failures.length };
console.log(JSON.stringify(summary));
if (runnerExit !== 1 || !pass || !fail || failures.length !== expected.length || actualKey !== expectedKey) {
  console.error('FIX-02B-C Suite 143 matrix mismatch; preserving this failure as evidence.');
  process.exit(1);
}
console.log('Exactly the four planned D-stage RED cases remain.');
