import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readDraftImages,imageCodecNotice} from '../../plugins/ai-chat/image-draft.ts';
import {createAiWorkState} from '../../plugins/ai-chat/work-state.ts';
import {canSubmitComposer} from '../../plugins/ai-chat/composer-policy.ts';
import {pngFixture} from './helpers/ai-image-fixture.mjs';
const a={projectId:'a',projectDataId:'d',sessionId:'one'},b={...a,sessionId:'two'};
const data=pngFixture(2,2),file=()=>new File([data],'image.png',{type:'image/png'});
test('D10 image draft reads exact bytes, validates size/type/count before reading any file',async()=>{
 const parts=await readDraftImages([file(),file()],[]);
 assert.deepEqual(parts.map(p=>Buffer.from(p.base64,'base64')),[data,data]);
 await assert.rejects(readDraftImages([file(),file(),file()],parts));
 await assert.rejects(readDraftImages([new File([data],'x.svg',{type:'image/svg+xml'})],[]));
 await assert.rejects(readDraftImages([new File([Buffer.alloc(5*1024*1024+1)],'x.png',{type:'image/png'})],[]));
});
test('D11 image-only draft blocks deactivation; other sessions and model changes preserve exact uncommitted draft',async()=>{
 const work=createAiWorkState(),parts=await readDraftImages([file()],[]);
 assert.equal(work.setImageDraft(a,parts),true);const original=work.imageDraft(a);
 assert.equal(work.canDeactivate(),false);assert.equal(work.imageDraft(b).length,0);
 work.notifyModelsChanged();assert.equal(work.imageDraft(a),original);
 assert.equal(work.setImageDraft(b,parts),true);work.commitImages(a,parts);assert.equal(work.imageDraft(a),original);
 work.commitImages(a,original);assert.equal(work.imageDraft(a).length,0);assert.equal(work.imageDraft(b).length,1);
 assert.equal(work.discardDrafts(),true);assert.equal(work.canDeactivate(),true);
});
test('D12 image-only submission and disabled model gate retain existing keyboard admission',()=>{
 const gate={draft:'',inputDisabled:false,sendDisabled:false,busy:false,composing:false,imageCount:1,imagesAllowed:true};
 assert.equal(canSubmitComposer(gate),true);
 assert.equal(canSubmitComposer({...gate,imagesAllowed:false}),false);
 assert.equal(canSubmitComposer({...gate,draft:'with text',imagesAllowed:false}),false);
 assert.equal(canSubmitComposer({...gate,composing:true}),false);
});


test('COMPAT02B codec notices distinguish unavailable and unconfirmed while preserving draft',async()=>{
 const work=createAiWorkState(),parts=await readDraftImages([new File([Buffer.from('UklGRjQAAABXRUJQVlA4TCgAAAAvAkAAAC8gEEjaH3qN+RcQFPk/2vwHH0QCg0K2EeDQvQSncBH9j2MF','base64')],'sample.webp',{type:'image/webp'})],[]);
 assert.equal(work.setImageDraft(a,parts),true);
 const before=work.imageDraft(a);
 for(const code of ['webp-codec-unavailable','webp-codec-unconfirmed']){
  assert.match(imageCodecNotice(code),/PNG 或 JPEG/);
  assert.match(imageCodecNotice(code),/草稿已保留/);
  assert.equal(work.imageDraft(a),before);
 }
 assert.equal(imageCodecNotice('unavailable'),null);
});
