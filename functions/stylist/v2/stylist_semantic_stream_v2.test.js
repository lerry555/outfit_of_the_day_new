const test = require('node:test');
const assert = require('node:assert/strict');
const {safePrefixV2,streamTextV2,validStreamFinalV2,streamPublicDocumentV2,STREAM_FAILURE_SUFFIX}=require('./stylist_semantic_stream_v2');
test('semantic stream has immutable prefix, no speculative suffix',()=>{
 const prefix='Selected owned items.';
 assert.equal(safePrefixV2(prefix),true);
 assert.equal(safePrefixV2('bad\nprefix.'),false);
 assert.equal(safePrefixV2(' unfinished'),false);
 const final=streamTextV2(prefix,'They match.');
 assert.equal(final,prefix+' They match.');
 assert.equal(validStreamFinalV2(prefix,final),true);
 assert.equal(validStreamFinalV2(prefix,'Selected other items.'),false);
 const lock={chatId:'chat',turnId:'turn',expectedRevision:0,prefix,expiresAt:123,token:'secret'};
 const start=streamPublicDocumentV2(lock);
 assert.equal(start.text,prefix); assert.equal(start.token,undefined);
 assert.throws(()=>streamPublicDocumentV2(lock,'streaming',final));
 assert.equal(streamPublicDocumentV2(lock,'done',final).text,final);
 assert.equal(streamPublicDocumentV2(lock,'failed',prefix+STREAM_FAILURE_SUFFIX).status,'failed');
});
