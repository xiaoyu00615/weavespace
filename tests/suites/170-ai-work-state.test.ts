import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blankCatalogForm,createAiWorkState} from '../../plugins/ai-chat/work-state.ts';
const a={projectId:'a',projectDataId:'identity-a',sessionId:'session-a'};
const other={...a,sessionId:'session-b'};
test('AIW01 drafts are scoped by project, project data identity and session; module instances isolated',()=>{
 const w=createAiWorkState();w.setMessage(a,'draft');
 assert.equal(w.message(a),'draft');assert.equal(w.message(other),'');
 assert.equal(w.message({...a,projectDataId:'replacement'}),'');
 assert.equal(w.message({...a,projectId:'b'}),'');
 assert.equal(createAiWorkState().message(a),'');
 assert.equal(w.canDeactivate(),false);assert.equal(w.resetClean(),false);
 w.commitMessage(a,'different');assert.equal(w.message(a),'draft');
 w.commitMessage(a,'draft');assert.equal(w.message(a),'');assert.equal(w.canDeactivate(),true);
});
test('AIW02 catalog form and unapproved catalog are guarded; confirmed catalog not dirty',()=>{
 const w=createAiWorkState();
 w.setCatalog('a',{catalog:[],form:{...blankCatalogForm(),label:'partially typed'},dirty:false,staged:false});
 assert.equal(w.canDeactivate(),false);assert.equal(w.catalog('b').form.label,'');
 w.setCatalog('a',{catalog:[],form:blankCatalogForm(),dirty:true,staged:false});
 assert.equal(w.canDeactivate(),false);
 w.setCatalog('a',{catalog:[],form:blankCatalogForm(),dirty:false,staged:true});
 assert.equal(w.canDeactivate(),true);
});
test('AIW03 operation lease survives view disposal, denies second operation and discard; stale finish cannot release a newer lease',()=>{
 const notices:boolean[]=[];const w=createAiWorkState(blocked=>notices.push(blocked));let revisions=0;
 const stop=w.subscribe(()=>revisions++);const finish=w.begin();assert.ok(finish);
 assert.equal(w.begin(),null);assert.equal(w.canDeactivate(),false);assert.equal(w.discardDrafts(),false);
 stop();finish();assert.equal(w.canDeactivate(),true);
 const second=w.begin();assert.ok(second);finish();assert.equal(w.isBusy(),true);second();
 assert.equal(w.canDeactivate(),true);assert.equal(revisions,1);assert.deepEqual(notices,[true,false,true,false]);
});
test('AIW04 explicit discard clears only in-memory drafts and no other plugin instance',()=>{
 const w=createAiWorkState(),separate=createAiWorkState();w.setMessage(a,'one');w.setMessage(other,'two');separate.setMessage(a,'keep');
 w.setCatalog('a',{catalog:[],form:blankCatalogForm(),dirty:true,staged:false});
 assert.equal(w.discardDrafts(),true);assert.equal(w.hasDrafts(),false);assert.equal(w.message(a),'');assert.equal(w.message(other),'');
 assert.equal(separate.message(a),'keep');assert.equal(w.canDeactivate(),true);
});
