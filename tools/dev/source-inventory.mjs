#!/usr/bin/env node
/** Read-only inventory of committed source, not the current working tree. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { TextDecoder } from 'node:util';

const MAX_BUFFER = 64 * 1024 * 1024;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MATCH = /identity|\.ino\b|\.dev\b|entryFacts|trashPayloadFacts|metadataAnchor/i;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function git(repo, args, input) {
  return execFileSync('git', ['-C', repo, ...args], {
    input, maxBuffer: MAX_BUFFER, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function options(args) {
  const out = { repo: process.cwd(), ref: '', scope: 'production' };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (!['--repo', '--ref', '--scope'].includes(key) || !value || seen.has(key)) {
      throw new Error('Usage: node tools/dev/source-inventory.mjs --ref <full commit SHA> [--repo <path>] [--scope production|extended]');
    }
    seen.add(key);
    out[key.slice(2)] = value;
  }
  if (!SHA.test(out.ref) || !['production', 'extended'].includes(out.scope)) {
    throw new Error('A full lowercase commit SHA and valid scope are required');
  }
  return out;
}

function inScope(path, scope) {
  if (scope === 'production') return /^(apps|packages|plugins)\/.*\.(ts|tsx)$/.test(path);
  return (/^(apps|packages|plugins|tests|tools)\/.*\.(ts|tsx|js|jsx|mjs|cjs|py|json)$/.test(path) ||
    /^(package\.json|tsconfig[^/]*\.json)$/.test(path)) &&
    !/(^|\/)(node_modules|dist|logs|coverage)(\/|$)|(^|\/)(package-lock\.json)$/.test(path);
}

function inventory({ repo, ref, scope }) {
  const commit = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]).toString('ascii').trim();
  if (commit !== ref) throw new Error('Ref is not the exact commit requested');
  const tree = git(repo, ['rev-parse', '--verify', `${commit}^{tree}`]).toString('ascii').trim();
  const entries = decoder.decode(git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit]))
    .split('\0').filter(Boolean).map(row => {
      const tab = row.indexOf('\t');
      const [mode, type, blob] = row.slice(0, tab).split(' ');
      if (tab < 0 || !SHA.test(blob)) throw new Error('Invalid ls-tree record');
      return { mode, type, blob, path: row.slice(tab + 1) };
    }).filter(row => inScope(row.path, scope))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const regular = entries.filter(row => row.type === 'blob' && /^100(644|755)$/.test(row.mode));
  const skipped = entries.filter(row => !regular.includes(row));
  const ids = [...new Set(regular.map(row => row.blob))];
  const objects = new Map();
  if (ids.length) {
    const data = git(repo, ['cat-file', '--batch'], Buffer.from(`${ids.join('\n')}\n`, 'ascii'));
    let pos = 0;
    for (const id of ids) {
      const end = data.indexOf(10, pos);
      if (end < 0) throw new Error(`Missing cat-file header: ${id}`);
      const header = data.subarray(pos, end).toString('ascii');
      const [actual, type, sizeText] = header.split(' ');
      const size = Number(sizeText);
      if (actual !== id || type !== 'blob' || !/^\d+$/.test(sizeText ?? '') || !Number.isSafeInteger(size)) {
        throw new Error(`Invalid cat-file header: ${header}`);
      }
      const start = end + 1;
      pos = start + size;
      if (pos >= data.length || data[pos] !== 10) throw new Error(`Truncated blob: ${id}`);
      const bytes = data.subarray(start, pos++);
      const hash = createHash(id.length === 40 ? 'sha1' : 'sha256')
        .update(`blob ${size}\0`).update(bytes).digest('hex');
      if (hash !== id) throw new Error(`Blob digest mismatch: ${id}`);
      const lines = decoder.decode(bytes).split(/\r?\n/);
      const hitLines = lines.flatMap((line, i) => MATCH.test(line) && !/^\s*(\*|\/\/)/.test(line) ? [i + 1] : []);
      objects.set(id, { bytes: size, sha256: createHash('sha256').update(bytes).digest('hex'), hitLines });
    }
    if (pos !== data.length) throw new Error('Unexpected trailing cat-file output');
  }
  const files = regular.map(({ path, mode, blob }) => ({ path, mode, blob, ...objects.get(blob) }));
  return { version: 1, commit, tree, scope, matchPattern: MATCH.source, matchFlags: MATCH.flags,
    selected: entries.length, scanned: files.length, skipped, files };
}

try {
  const report = inventory(options(process.argv.slice(2)));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
