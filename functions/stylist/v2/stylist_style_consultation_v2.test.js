const test=require('node:test');const assert=require('node:assert/strict');
const {personalStyleConsultationV2:parse,styleConsultationReplyV2:reply,styleConsultationDecisionV2:decision}=require('./stylist_style_consultation_v2');
test('personal style feasibility routes to wardrobe, without matching event or generic theory',()=>{
 for(const message of ['zaujímalo by ma či by som sa vedel obliecť do old money štýlu','Mám v šatníku kúsky na minimalistický štýl?','Mohol by som nosiť elegantný štýl?']) assert.ok(parse(message),message);
 for(const message of ['Čo je old money štýl?','Dnes idem na svadbu v old money štýle','Zostav mi outfit v old money štýle','Ako sa obliekať všeobecne v streetwear štýle?'])assert.equal(parse(message),null,message);
});
test('offer only acts on immediately following yes and show requests',()=>{
 const m={query:'old money',offeredAtRevision:3};for(const input of ['áno','ukáž mi ten outfit','ukáž mi celý outfit','jasné prosím'])assert.equal(reply(input,m,3),'yes');assert.equal(reply('nie ďakujem',m,3),'no');assert.equal(reply('áno',m,4),null);assert.equal(reply('idem do hôr',m,3),null);
});
test('style preview only displays verified IDs and does not change outfit or shop',()=>{
 const out=decision({assistantText:'Táto košeľa sa hodí.',display:{itemIds:['known','invented','known']}},[{id:'known'}]);assert.equal(out.action,'show_items');assert.deepEqual(out.display.itemIds,['known']);assert.equal(out.suppressAutomaticShopping,true);assert.match(out.assistantText,/ukážkový outfit/);assert.equal(decision({display:{itemIds:['invented']}},[]).action,'chat');
});
