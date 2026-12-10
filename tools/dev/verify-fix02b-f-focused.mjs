import { readFileSync } from 'node:fs';

const [logPath, exitText] = process.argv.slice(2);
if (!logPath || exitText === undefined) {
  console.error('Usage: node verify-fix02b-f-focused.mjs <tap-log> <runner-exit-code>');
  process.exit(2);
}
const runnerExit = Number(exitText);
const log = readFileSync(logPath, 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
const one = (pattern, label) => {
  const matches = [...log.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`${label}: expected exactly one summary line, found ${matches.length}`);
  return Number(matches[0][1]);
};
const summary = {
  runnerExit,
  tests: one(/^# tests (\d+)\s*$/gm, '# tests'),
  pass: one(/^# pass (\d+)\s*$/gm, '# pass'),
  fail: one(/^# fail (\d+)\s*$/gm, '# fail'),
  cancelled: one(/^# cancelled (\d+)\s*$/gm, '# cancelled'),
  skipped: one(/^# skipped (\d+)\s*$/gm, '# skipped'),
  todo: one(/^# todo (\d+)\s*$/gm, '# todo'),
};
console.log(JSON.stringify(summary));
if (runnerExit !== 0 || summary.tests < 221 || summary.fail !== 0 || summary.cancelled !== 0 || summary.skipped !== 0 || summary.todo !== 0) {
  console.error('FIX-02B-F focused cross-layer gate failed: require >=221 tests and zero failures/cancellations/skips/TODOs.');
  process.exit(1);
}
console.log(`FIX-02B-F focused cross-layer: ${summary.tests}/${summary.tests} pass; zero failures/cancellations/skips/TODOs.`);
