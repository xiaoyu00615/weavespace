import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const manifest = JSON.parse(read('../manifest.json'));
const entry = read('../theme.css');
const modules = [...entry.matchAll(/@import "\.\/([^"]+)";/g)].map(m => m[1]);
const scope = /:root\[data-ws-theme="paper-slate"\]\s*\{[^{}]+\}/g;
const css = modules.map(path => read('../'+path)).join('\n');
const values = new Map([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1],m[2].trim()]));
function resolve(key, seen = []) {
  assert.ok(!seen.includes(key), 'cyclic token: '+key);
  const value = values.get(key);
  assert.ok(value, 'undefined token: '+key);
  return value.startsWith('var(') ? resolve(value.slice(4,-1), [...seen,key]) : value;
}
function brightness(hex){
  assert.match(hex,/^#[a-f\d]{6}$/);
  const n=hex.slice(1).match(/../g).map(h=>parseInt(h,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
  return .2126*n[0]+.7152*n[1]+.0722*n[2];
}
function contrast(a,b){
  const [lo,hi]=[brightness(resolve(a)),brightness(resolve(b))].sort((x,y)=>x-y);
  return (hi+.05)/(lo+.05);
}

test('all modules are independent folders and contain no unscoped rules or external loads', () => {
  assert.deepEqual(modules.map(x=>x.split('/')[0]), ['palette','workbench','documents','interaction','adapter']);
  assert.equal(entry.replace(/@import "\.\/[^"]+";/g,'').trim(),'');
  assert.equal(css.replace(/\/\*[\s\S]*?\*\//g,'').replace(scope,'').trim(),'');
  assert.doesNotMatch(css, /(?:@import\b|url\s*\()/);
  assert.deepEqual(manifest.permissions, []);
  assert.equal(manifest.hostLoading,'not-registered');
  for(const key of values.keys()) resolve(key);
});

test('document text and selection labels exceed 4.5:1; active and focus edges exceed 3:1', () => {
  for (const [a,b,n] of [
    ['--text','--ws-workbench-editor-surface',4.5],
    ['--muted','--workbench-sidebar',4.5], ['--rail-muted','--rail',4.5],
    ['--rail-active','--rail-selection',4.5], ['--muted','--ws-workbench-empty-surface',4.5],
    ['--warn','--ws-workbench-editor-surface',4.5],
    ['--ws-workbench-pane-current-edge','--ws-workbench-editor-surface',3],
    ['--ws-workbench-pane-current-edge','--ws-workbench-empty-surface',3],
    ['--ws-workbench-keyboard-focus','--rail-selection',3],
  ]) assert.ok(contrast(a,b)>=n,`${a} vs ${b}: ${contrast(a,b).toFixed(2)}`);
});

test('stable contrast and separated host roles', () => {
  assert.notEqual(resolve('--ws-workbench-editor-surface'),resolve('--workbench-sidebar'));
  assert.notEqual(resolve('--rail-selection'),resolve('--rail'));
  assert.notEqual(resolve('--ws-workbench-pane-current-edge'),resolve('--ws-workbench-split-divider'));
});
