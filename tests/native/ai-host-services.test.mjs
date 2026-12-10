import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHostAiServices} from '../../apps/server/src/ai-services.ts';
const profile={id:'model',label:'Test',model:'synthetic',endpoint:'https://provider.example/v1/chat/completions'};
function deps(actorId='host'){
 return {actorId,sessions:{runtime:{withDiskOp:async(_id,work)=>work(),assertUsable:()=>({})},
  permission:{authorize:()=>({allowed:true})},actorId,native:{},allow:()=>true},
  models:{catalog:[profile],vault:{read:()=>null,write:()=>true,remove:()=>true},canUse:()=>true,canManage:()=>true}};
}
test('H01 Host composition creates one shared session/model/chat service set',()=>{
 const services=createHostAiServices(deps());
 assert.equal(typeof services.sessions.create,'function');assert.equal(typeof services.sessions.read,'function');
 assert.equal(typeof services.models.setCredential,'function');assert.equal(typeof services.models.run,'function');
 assert.equal(typeof services.chat.send,'function');assert.equal(typeof services.chat.cancel,'function');
 assert.deepEqual(services.models.list('host'),[{id:'model',label:'Test',model:'synthetic'}]);
});
test('H02 actor identity mismatch is rejected at composition boundary',()=>{
 assert.throws(()=>createHostAiServices({...deps(),sessions:{...deps().sessions,actorId:'foreign'}}),/actor binding mismatch/);
});
