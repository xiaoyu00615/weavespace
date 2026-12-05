import { readFileSync } from 'node:fs';

const [logPath, exitText] = process.argv.slice(2);
if (!logPath || exitText === undefined) {
  console.error('Usage: node verify-fix02b-f-p0.mjs <p0-log> <runner-exit-code>');
  process.exit(2);
}
const runnerExit = Number(exitText);
const log = readFileSync(logPath, 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
const one = (pattern, label) => {
  const matches = [...log.matchAll(pattern)];
  if (matches.length !== 1) throw new Error(`${label}: expected exactly one summary line, found ${matches.length}`);
  return Number(matches[0][1]);
};
const suiteHeader = [...log.matchAll(/^\[p0\] runId=(\d+) suites=(\d+)\s*$/gm)];
const loadedSuites = [...log.matchAll(/^\[p0\] loading (.+\.test\.ts)\s*$/gm)].map((m) => m[1]);
const summary = {
  runnerExit,
  suitesDiscovered: suiteHeader.length === 1 ? Number(suiteHeader[0][2]) : null,
  suitesLoaded: loadedSuites.length,
  uniqueSuitesLoaded: new Set(loadedSuites).size,
  tests: one(/^# tests (\d+)\s*$/gm, '# tests'),
  pass: one(/^# pass (\d+)\s*$/gm, '# pass'),
  fail: one(/^# fail (\d+)\s*$/gm, '# fail'),
  cancelled: one(/^# cancelled (\d+)\s*$/gm, '# cancelled'),
  skipped: one(/^# skipped (\d+)\s*$/gm, '# skipped'),
  todo: one(/^# todo (\d+)\s*$/gm, '# todo'),
};
console.log(JSON.stringify(summary));
if (runnerExit !== 0 || suiteHeader.length !== 1 || summary.suitesDiscovered !== 148 || summary.suitesLoaded !== 148 || summary.uniqueSuitesLoaded !== 148 || summary.tests < 1 || summary.fail !== 0 || summary.cancelled !== 0) {
  console.error('FIX-02B-F full P0 gate failed: require all 148 suites loaded, process exit 0, non-empty TAP, zero failures/cancellations. Skips/TODOs are reported, not silently reclassified.');
  process.exit(1);
}
console.log(`FIX-02B-F full P0: ${summary.tests} tests; ${summary.pass} pass; ${summary.fail} fail; ${summary.cancelled} cancelled; ${summary.skipped} skipped; ${summary.todo} TODO; 148/148 suites loaded.`);
