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

test('structured consultation retains all owned examples, validates disjoint groups, recommends only words and avoids shopping',()=>{
 const wardrobe=Array.from({length:50},(_,i)=>({id:`item${i}`,name:`Kus ${i}`}));
 const group={intro:'Mas vhodne kusky.',bestItemIds:[...wardrobe.slice(0,30).map(x=>x.id),'invented','item0'],compromiseItemIds:wardrobe.slice(25).map(x=>x.id),recommendedText:'Dopln si mokasiny.'};
 const out=decision({styleConsultation:group},wardrobe);assert.equal(out.styleConsultation.bestItemIds.length,30);assert.equal(out.styleConsultation.compromiseItemIds.length,20);assert.equal(out.display.itemIds.length,50);assert.match(out.assistantText,/Dopln si mokasiny/);assert.match(out.assistantText,/Najvhodnej/);assert.equal(out.suppressAutomaticShopping,true);
 const capped=decision({styleConsultation:group},Array.from({length:200},(_,i)=>({id:`item${i}`})));assert.match(capped.styleConsultation.intro,/200/);assert.equal(capped.styleConsultation.recommendedText,'');
});
test('specialized model schema has full capacity independently of ordinary action schema',async()=>{
 const {createOpenAiOneBrainModelPortV2}=require('./openai_one_brain_model_port_v2');
 const wardrobe=Array.from({length:48},(_,i)=>({id:`item${i}`,name:`Kus ${i}`}));
 wardrobe[0].stylingVisualEvidence="large red logo";wardrobe[0].patterns=["graphic"];wardrobe[0].fit="regular";
 const result={intro:'Tipy',bestItemIds:wardrobe.map(x=>x.id),compromiseItemIds:[],recommendedText:''};
 const port=createOpenAiOneBrainModelPortV2({executeStructured:async cfg=>{assert.equal(cfg.schemaName,'stylist_v2_style_consultation');assert.equal(cfg.schema.properties.bestItemIds.maxItems,200);const sent=JSON.parse(cfg.messages[1].content).toolResults.wardrobeItems;assert.equal(sent.length,48);assert.equal(sent[0].stylingVisualEvidence,"large red logo");assert.deepEqual(sent[0].patterns,["graphic"]);assert.equal(sent[1].stylingVisualEvidence,null);assert.ok(cfg.maxOutputTokens>2000);return result;}});
 const envelope=await port.brainTurn({stage:'answer',request:{turnId:'style',latestUserInput:'Moj styl'},session:{context:{},currentOutfit:{itemIds:[]},conversationMemory:{}},toolResults:{wardrobeItems:wardrobe},runtimeConstraints:{styleConsultation:true,allowClarification:false}});assert.deepEqual(envelope.result.styleConsultation,result);
});
test('wire materialization preserves groups beyond both old caps and canonical replay',async()=>{
 const {legacyCompatibleResponse}=require('./stylist_production_bridge_v2');
 const {validateTurnResultContractV2}=require('./stylist_turn_contract_v2');
 const wardrobe=Array.from({length:65},(_,i)=>({id:`item${i}`,name:`Kus ${i}`}));
 const raw=decision({styleConsultation:{intro:'Tipy',bestItemIds:wardrobe.slice(0,35).map(x=>x.id),compromiseItemIds:wardrobe.slice(35).map(x=>x.id),recommendedText:'Rada.'}},wardrobe);
 const {preserveActiveOutfit,suppressAutomaticShopping,...wire}=raw;
 const canonical=validateTurnResultContractV2({...wire,turnId:'style',resultingOutfit:{itemIds:[]},resultingSessionRevision:1,quickReplies:[]},{revision:0,currentOutfit:{itemIds:[]}});
 const replay=JSON.parse(JSON.stringify(canonical));assert.throws(()=>validateTurnResultContractV2({...replay,styleConsultation:{...replay.styleConsultation,compromiseItemIds:['item0']}},{revision:0,currentOutfit:{itemIds:[]}}),/groups/);
 const reply=await legacyCompatibleResponse({result:replay,sessionId:'style',wardrobeTool:{async materialize(ids){assert.ok(ids.length<=20);return wardrobe.filter(x=>ids.includes(x.id));}}});assert.deepEqual(reply.styleConsultation,canonical.styleConsultation);assert.equal(reply.displayItems.length,65);assert.equal(reply.resultingOutfitItems.length,0);assert.equal(reply.quickReplyMode,'none');assert.equal(reply.outfitChanged,false);
});
