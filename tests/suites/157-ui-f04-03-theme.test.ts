import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createPluginRuntime, type PluginRuntime } from '../../packages/plugin-runtime/index.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const cap='workspace.theme';
type Theme={owner:string;key:string;id:string;title:string;order:number;apiVersion:1;tokens:Readonly<Record<string,string>>};
type ThemeModule={
 THEME_CAPABILITY:string;
 MAX_THEMES:number;
 collectThemes(runtime:Pick<PluginRuntime,'providersOf'|'resolveCapability'>):readonly Theme[];
 validateThemeTokens(value:unknown):Readonly<Record<string,string>>|null;
 resolveThemeKey(themes:readonly Pick<Theme,'key'>[],requested:string|null):string|null;
 themeStyle(theme:Theme|null|undefined):Readonly<Record<string,string>>;
};
async function theme():Promise<ThemeModule>{
 const url=new URL('../../apps/shell/src/capabilities/themes.ts',import.meta.url);
 assert.ok(existsSync(url),'typed theme capability module must exist');
 return import(url.href) as Promise<ThemeModule>;
}
const manifest=(id:string,provides=[cap]):PluginManifest=>({
 id,provides,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.ts'},
});
const impl=(id='light',order=0)=>({id,title:id,order,apiVersion:1,tokens:{chrome:'#F5F5F5',emptySurface:'#FAFAFA'}});
async function add(r:PluginRuntime,id:string,value:unknown,provides=[cap]){
 assert.equal(r.register(manifest(id,provides),{capabilities:{[cap]:value}}).ok,true);
 await r.activate(id);
}
const src=(p:string)=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');

test('F04T-01 declared active exact theme owners only; deactivation removes contribution',async()=>{
 const t=await theme();assert.equal(t.THEME_CAPABILITY,cap);
 const r=createPluginRuntime();
 await add(r,'example.good',impl());await add(r,'example.missing',undefined);await add(r,'example.rogue',impl(),['file.viewer']);
 r.register(manifest('example.inactive'),{capabilities:{[cap]:impl()}});
 assert.deepEqual(t.collectThemes(r).map(x=>x.key),['example.good:light']);
 await r.deactivate('example.good');assert.deepEqual(t.collectThemes(r),[]);
 await r.activate('example.good');assert.deepEqual(t.collectThemes(r).map(x=>x.key),['example.good:light']);
});
test('F04T-02 bounded deterministic order with owner-local ID collisions',async()=>{
 const t=await theme(),r=createPluginRuntime();
 for(const [id,order] of [['z',1],['c',0],['a',0],['b',0],['d',0],['first',-1]] as const)await add(r,'example.'+id,impl('same',order));
 assert.equal(t.MAX_THEMES,4);
 assert.deepEqual(t.collectThemes(r).map(x=>x.key),['example.first:same','example.a:same','example.b:same','example.c:same']);
});
test('F04T-03 all-or-nothing hex-only allowlist; reject arbitrary CSS and unsupported dark surfaces',async()=>{
 const t=await theme();
 for(const v of [null,[],{}, {chrome:'#fff'}, {chrome:'url(https://example.invalid)'},{chrome:'var(--text)'},{chrome:'#ffffff;position:fixed'},{chrome:'#111111'},{chrome:'#FFFFFF',fontSize:'12px'},{'--accent':'#FFFFFF'},{chrome:42},Object.create({chrome:'#FFFFFF'})])
  assert.equal(t.validateThemeTokens(v),null);
 const accessor=Object.defineProperty({},'chrome',{enumerable:true,get(){throw Error('must not evaluate getter')}});
 assert.equal(t.validateThemeTokens(accessor),null);
 const tokens=t.validateThemeTokens({chrome:'#F5F5F5',emptySurface:'#FAFAFA'});
 assert.deepEqual(tokens,{chrome:'#f5f5f5',emptySurface:'#fafafa'});assert.ok(Object.isFrozen(tokens));
});
test('F04T-04 malformed theme cannot hide healthy theme; token data is copied and frozen',async()=>{
 const t=await theme(),r=createPluginRuntime();
 const bad=Object.defineProperty({},'id',{get(){throw Error('bad')}});
 for(const [i,v] of [null,bad,{...impl(),title:' '},{...impl(),apiVersion:2},{...impl('BAD')},{...impl(),order:101},{...impl(),tokens:{chrome:'#000000'}}].entries())await add(r,'example.p'+i,v);
 const value=impl('healthy');await add(r,'example.good',value);
 const out=t.collectThemes(r);assert.deepEqual(out.map(x=>x.key),['example.good:healthy']);
 value.tokens.chrome='#000000';assert.equal(out[0].tokens.chrome,'#f5f5f5');
 assert.ok(Object.isFrozen(out[0].tokens));
});
test('F04T-05 neutral default never auto-selects first provider; stale/disabled selection resolves neutral',async()=>{
 const t=await theme(),list=[{key:'a:light'},{key:'b:light'}];
 assert.equal(t.resolveThemeKey(list,null),null);
 assert.equal(t.resolveThemeKey(list,'missing'),null);
 assert.equal(t.resolveThemeKey(list,'b:light'),'b:light');
 assert.equal(t.resolveThemeKey([], 'b:light'),null);
});
test('F04T-06 theme maps only approved semantic variables, neutral clears every override',async()=>{
 const t=await theme(),r=createPluginRuntime();await add(r,'example.good',impl());
 const selected=t.collectThemes(r)[0];
 assert.deepEqual(t.themeStyle(selected),{'--ws-workbench-chrome':'#f5f5f5','--ws-workbench-empty-surface':'#fafafa'});
 assert.deepEqual(t.themeStyle(null),{});
});
test('F04T-07 generic registry, selection and scoped host wiring; no global CSS injection',()=>{
 const reg=src('apps/shell/src/capabilities/registry.ts');
 const ctx=src('apps/shell/src/capabilities/CapabilityContext.tsx');
 const shell=src('apps/shell/src/layout/ShellLayout.tsx');
 const ui=src('apps/shell/src/components/theme/ThemeSelector.tsx');
 assert.match(reg,/collectThemes/);assert.match(ctx,/selectTheme/);assert.match(shell,/themeStyle/);
 assert.match(src('apps/shell/src/components/PluginPanel.tsx'),/<ThemeSelector/);
 assert.match(ui,/selectTheme/);assert.doesNotMatch(ui,/plugins\//);
 assert.doesNotMatch(shell,/document\.documentElement\.style|innerHTML/);
});
test('F04T-08 standalone light validation plugin declares no permission or file extension',()=>{
 const m=JSON.parse(src('plugins/themes/mist-gray/manifest.json')) as PluginManifest;
 assert.deepEqual(m.provides,[cap]);assert.deepEqual(m.requestedPermissions,[]);assert.deepEqual(m.fileExtensions,[]);
 assert.match(src('plugins/themes/mist-gray/client.ts'),/workspace\.theme/);
 assert.match(src('apps/shell/src/capabilities/registry.ts'),/plugins\/themes\/mist-gray\/client\.ts/);
});
