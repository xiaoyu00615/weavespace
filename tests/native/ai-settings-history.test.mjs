import assert from 'node:assert/strict';
import {test} from 'node:test';
import {blankCatalogForm,catalogCanStage,createAiWorkState} from '../../plugins/ai-chat/work-state.ts';

test('HF09-01 unread empty catalog is not a confirmed replacement',()=>{
 const work=createAiWorkState();
 const empty=work.catalog('p');
 assert.equal(catalogCanStage({...empty,dirty:true}),false);
 const initialized={...empty,initialized:true,dirty:true};
 assert.equal(catalogCanStage(initialized),true,'explicitly loaded empty catalog can be modified');
 assert.equal(catalogCanStage({...initialized,form:{...blankCatalogForm(),model:'unfinished'}}),false);
 assert.equal(catalogCanStage({...initialized,dirty:false}),false);
 work.setCatalog('p',initialized);assert.equal(work.canDeactivate(),false);
 assert.equal(work.discardDrafts(),true);assert.equal(catalogCanStage(work.catalog('p')),false);
});
test('HF09-02 selection hints are scoped by verified project data identity and membership',()=>{
 const work=createAiWorkState();
 work.rememberSelection('p','data-one','s2','m2');
 assert.deepEqual(work.selection('p','data-one',['s1','s2'],['m1','m2']),{sessionId:'s2',profileId:'m2'});
 assert.deepEqual(work.selection('p','data-two',['s1','s2'],['m1','m2']),{sessionId:'s1',profileId:'m1'});
 assert.deepEqual(work.selection('q','data-one',['s1','s2'],['m1','m2']),{sessionId:'s1',profileId:'m1'});
 assert.deepEqual(work.selection('p','data-one',['s1'],['m1']),{sessionId:'s1',profileId:''},'an explicitly saved model that is no longer available must fail closed instead of silently switching providers');
 assert.equal(work.canDeactivate(),true,'selection hints do not create drafts');
 assert.equal(work.resetClean(),true);
 assert.deepEqual(work.selection('p','data-one',['s1','s2'],['m1','m2']),{sessionId:'s2',profileId:'m2'});
});
