import assert from 'node:assert/strict';
import {test} from 'node:test';
import {projectResourceReference,resourceRequestKey,admitsProjectResource,type ResourceAdmissionSnapshot,type PaneViewSubject,type ResourceViewInstance} from '../../packages/contracts/resource-view.ts';

const base={workspaceKey:'ws:1',projectId:'p:1',path:'art/a.PNG',anchor:'tree:1',extension:'.PNG',providerId:'weavespace.image-viewer'};
function ref(){const r=projectResourceReference(base);assert.ok(r);return r;}
const current:ResourceAdmissionSnapshot={mode:'live',workspaceMode:'multi',navKey:'projects',workspaceKey:'ws:1',activeProjectId:'p:1',projectReady:true,viewer:{providerId:'weavespace.image-viewer',active:true,acceptsBytes:true,extensions:['.png','.jpg']}};

test('IMG-VIEW-01A reference is immutable metadata, never a document buffer or byte cache',()=>{
 const input={...base,bytes:new Uint8Array([1]),token:'test-only',docId:'not-a-doc',hostViewId:'not-a-view'};
 const r=projectResourceReference(input);assert.ok(r);assert.ok(Object.isFrozen(r));
 assert.deepEqual(Object.keys(r).sort(),['anchor','extension','kind','path','projectId','providerId','workspaceKey']);
 assert.equal(r.extension,'.png');input.path='changed';assert.equal(r.path,base.path);
});
test('IMG-VIEW-01B empty or malformed identity rejected without normalizing Host path',()=>{
 for(const key of Object.keys(base) as (keyof typeof base)[]) assert.equal(projectResourceReference({...base,[key]:' '}),null,key);
 assert.equal(projectResourceReference({...base,extension:'png'}),null);
 assert.equal(projectResourceReference({...base,path:'bad\0path'}),null);
 const r=projectResourceReference({...base,path:'dir/../a.PNG'});assert.equal(r?.path,'dir/../a.PNG','Host, not metadata constructor, decides path authorization');
});
test('IMG-VIEW-01C request keys distinguish scope, anchor and provider',()=>{
 const original=ref();assert.equal(resourceRequestKey(original),resourceRequestKey(ref()));
 for(const key of ['workspaceKey','projectId','path','anchor','providerId'] as const){
  const next=projectResourceReference({...base,[key]:base[key]+':other'});assert.ok(next);assert.notEqual(resourceRequestKey(original),resourceRequestKey(next),key);
 }
 const a=projectResourceReference({...base,workspaceKey:'a:b',projectId:'c'});
 const b=projectResourceReference({...base,workspaceKey:'a',projectId:'b:c'});
 assert.ok(a&&b);assert.notEqual(resourceRequestKey(a),resourceRequestKey(b));
});
test('IMG-VIEW-01D same resource can be placed in two independent views without fake document ids',()=>{
 const reference=ref();const left:ResourceViewInstance={kind:'readonly-resource',reference,viewInstanceId:'r:1',groupId:'g:1'};
 const right:ResourceViewInstance={...left,viewInstanceId:'r:2',groupId:'g:2'};
 const subject:PaneViewSubject={kind:'readonly-resource',reference};
 assert.notEqual(left.viewInstanceId,right.viewInstanceId);assert.equal(left.reference,right.reference);
 assert.equal(subject.kind,'readonly-resource');assert.equal('docId' in left,false);assert.equal('hostViewId' in left,false);
});
test('IMG-VIEW-01E UI admission requires exact current project, mode and workspace',()=>{
 assert.equal(admitsProjectResource(ref(),current),true);
 for(const patch of [{mode:'demo'},{workspaceMode:'single'},{navKey:'plugins'},{workspaceKey:'other'},{activeProjectId:'other'},{projectReady:false},{workspaceKey:null},{activeProjectId:null}]){
  assert.equal(admitsProjectResource(ref(),{...current,...patch}),false,JSON.stringify(patch));
 }
});
test('IMG-VIEW-01F viewer loss, changed owner or unsupported extension denies admission',()=>{
 const viewer=current.viewer;assert.ok(viewer);
 for(const v of [null,{...viewer,active:false},{...viewer,acceptsBytes:false},{...viewer,providerId:'other'},{...viewer,extensions:['.txt']}]){
  assert.equal(admitsProjectResource(ref(),{...current,viewer:v}),false);
 }
});
