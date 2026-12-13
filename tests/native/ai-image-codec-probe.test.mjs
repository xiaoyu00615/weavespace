import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {checkIncomingWebpCodec} from '../../packages/storage/ai-image-codec-probe.ts';
const part={mimeType:'image/webp',data:Buffer.from('UklGRjQAAABXRUJQVlA4TCgAAAAvAkAAAC8gEEjaH3qN+RcQFPk/2vwHH0QCg0K2EeDQvQSncBH9j2MF','base64')};
test('COMPAT02B-P01 probe never touches text, PNG or JPEG paths; only fixed WebP pixels are passed',()=>{
 let called=0;const decoder=(mime,bytes)=>{called++;assert.equal(mime,'image/webp');assert.equal(createHash('sha256').update(bytes).digest('hex'),'8433db2bacafb2dc13329cf9a1f8cd90d849e9b909dc634c405ff79c8a91899a');return {status:'ready',width:3,height:2};};
 assert.equal(checkIncomingWebpCodec([],decoder),'ready');
 assert.equal(checkIncomingWebpCodec([{mimeType:'image/png',data:Buffer.alloc(1)},{mimeType:'image/jpeg',data:Buffer.alloc(1)}],decoder),'ready');
 assert.equal(called,0);
 assert.equal(checkIncomingWebpCodec([{...part,data:Buffer.from('not-probe')},part],decoder),'ready');assert.equal(called,1);
});
test('COMPAT02B-P02 missing decoder, unavailable, malformed result, wrong dimensions and exceptions fail closed',()=>{
 assert.equal(checkIncomingWebpCodec([part],undefined),'unavailable');
 assert.equal(checkIncomingWebpCodec([part],()=>({status:'unavailable'})),'unavailable');
 for(const decoder of [()=>({status:'invalid'}),()=>({status:'limit'}),()=>({status:'ready',width:2,height:3}),()=>null,()=>{throw Error('private path');}])assert.equal(checkIncomingWebpCodec([part],decoder),'unconfirmed');
});
