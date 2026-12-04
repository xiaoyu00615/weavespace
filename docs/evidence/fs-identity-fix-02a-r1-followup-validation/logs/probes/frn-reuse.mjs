import { mkdtempSync, writeFileSync, unlinkSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'frn-'));
const p = join(dir, 'probe.txt');
const N = 2000;
let fullEqual = 0, recordEqual = 0, recordEqualSeqDiff = 0;
const diffs = [];
for (let i = 0; i < N; i++) {
  writeFileSync(p, 'A');
  const a = lstatSync(p, { bigint: true });
  unlinkSync(p);
  writeFileSync(p, 'A');
  const b = lstatSync(p, { bigint: true });
  if (a.dev === b.dev && a.ino === b.ino) fullEqual += 1;
  const ra = a.ino & 0xffffffffffffn, rb = b.ino & 0xffffffffffffn;
  if (ra === rb) { recordEqual += 1; if (a.ino !== b.ino) recordEqualSeqDiff += 1; }
  diffs.push((b.ino - a.ino).toString());
}
rmSync(dir, { recursive: true, force: true });
const hist = {};
for (const d of diffs) hist[d] = (hist[d] ?? 0) + 1;
console.log(JSON.stringify({ iterations: N, fullIdentityEqual: fullEqual, recordLo48Equal: recordEqual, recordEqualButSeqDiffers: recordEqualSeqDiff, deltaHistogram: hist }, null, 2));
