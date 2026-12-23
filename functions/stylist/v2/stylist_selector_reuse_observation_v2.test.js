"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createSelectorReuseObserverV2}=require("./stylist_selector_reuse_observation_v2");
const {createOpenAiOutfitSelectorV2}=require("./openai_outfit_selector_v2");
const hash=c=>c.repeat(64);
test("potential reuse is scope-isolated, time-bounded, and stores no raw inputs or logs",()=>{
 let now=100; const observer=createSelectorReuseObserverV2({clock:()=>now,maxEntries:2});
 const observe=(scope,prefix,full)=>observer({scope:hash(scope),prefix:hash(prefix),full:hash(full)});
 assert.deepEqual(observe("a","b","c"),{potential:"not_seen_on_instance",ageBucket:null});
 now+=15_000;assert.deepEqual(observe("a","b","c"),{potential:"identical_input",ageBucket:"under_1m"});
 now+=60_000;assert.deepEqual(observe("a","b","d"),{potential:"different_input",ageBucket:"1_to_5m"});
 assert.equal(observe("e","b","d").potential,"not_seen_on_instance");
 assert.equal(observe("f","a","b").potential,"not_seen_on_instance");
 assert.equal(observe("a","b","d").potential,"not_seen_on_instance");
 now+=30*60_000;assert.equal(observe("a","b","d").potential,"not_seen_on_instance");
 assert.equal(observer({scope:"private user",prefix:hash("a"),full:hash("b")}),null);
});
function context(){return {selection:{action:"generate_outfit",intentSummary:"party",requestedConstraints:[],context:{activity:{id:"dinner"}},candidateItems:Array.from({length:48},(_,i)=>({id:"i"+i,formality:3}))},visualEvidence:Array.from({length:24},(_,i)=>({id:"i"+i,imageUrl:"https://private.invalid/photo"+i}))};}
test("normal request bytes unchanged; different-intent potential only, QA/edit/failure do not observe",async()=>{
 const calls=[],events=[];const raw={selectedItemIds:["i0","i1","i2"],selectionReasons:[],compromises:[],missingWardrobeNeeds:[]};
 const observer=createSelectorReuseObserverV2({clock:()=>100});
 const create=(o={})=>createOpenAiOutfitSelectorV2({env:{},logger:{info(name,data){if(name==="STYLIST_V2_SELECTOR_CACHE_OPPORTUNITY")events.push(data)}},
   executeStructured:async spec=>{calls.push(JSON.stringify(spec));return raw},...o});
 await create().select(context());
 const observed=create({observationScope:hash("a"),observeReuse:observer});
 assert.deepEqual(await observed.select(context()),raw);
 assert.equal(calls[0],calls[1]);
 const different=context();different.selection.intentSummary="office";
 await observed.select(different);
 assert.deepEqual(events,[{potential:"not_seen_on_instance",ageBucket:null},{potential:"different_input",ageBucket:"under_1m"}]);
 assert.doesNotMatch(JSON.stringify(events),/private|party|office|photo|[a-f0-9]{64}/);
 await observed.select(different,{attempt:2,feedback:{source:"quality_judge"}});
 const edit=context();edit.selection.action="edit_outfit";await observed.select(edit);
 await create({observationScope:hash("a"),observeReuse:observer,takeSelectorQa:async()=>"prefix_A"}).select(context());
 const failed=create({observationScope:hash("a"),observeReuse:observer,executeStructured:async()=>({selectedItemIds:[]})});await failed.select(context());
 assert.equal(events.length,2);
 const throwing=create({observationScope:hash("a"),observeReuse:()=>{throw Error("test")}});assert.deepEqual(await throwing.select(context()),raw);
});


function styleContext(){const x=context();x.selection.intentSummary="party. Cestu neries.";x.selection.context={activity:{id:"dinner"},environment:"indoor",groundingRequirements:{weatherRequired:false}};return x;}
test("production style-only prefix keeps exact model, reasoning, schema, candidates and visuals for varied wardrobe sizes",async()=>{
 const raw={selectedItemIds:["i0","i1","i2"],selectionReasons:[],compromises:[],missingWardrobeNeeds:[]};
 const snapshots=[],logs=[];
 const create=(enabled,overrides={})=>createOpenAiOutfitSelectorV2({env:{},productionPrefixEnabled:enabled,observationScope:hash("a"),logger:{info(name,data){logs.push([name,data]);}},
   executeStructured:async spec=>{const prefix=spec.takeSelectorPrefix?.();if(prefix)assert.equal(spec.takeSelectorPrefix(),null);snapshots.push({spec,prefix});return raw;},...overrides});
 for(const [count,visuals] of [[48,24],[12,8],[30,16]]){
   const x=styleContext();x.selection.candidateItems=x.selection.candidateItems.slice(0,count);x.visualEvidence=x.visualEvidence.slice(0,visuals);
   x.selection.context={activity:{id:"dinner"},environment:"indoor",groundingRequirements:{weatherRequired:false}};
   await create(false).select(x);await create(true).select(x);
   const [baseline,variant]=snapshots.slice(-2);
   assert.equal(baseline.prefix,undefined);assert.ok(variant.prefix);
   const {takeSelectorPrefix,...unchanged}=variant.spec;
   assert.deepEqual(unchanged,baseline.spec);
   const [sys,user]=variant.prefix;
   assert.deepEqual(sys,baseline.spec.input[0]);
   const orig=JSON.parse(baseline.spec.input[1].content[0].text);
   const stable=JSON.parse(user.content[0].text),turn=JSON.parse(user.content.at(-1).text);
   assert.deepEqual({...stable,...turn},orig);
   let marked=0;
   const imgs=user.content.slice(1,-1).map(({prompt_cache_breakpoint,...rest})=>{if(prompt_cache_breakpoint){marked++;assert.deepEqual(prompt_cache_breakpoint,{mode:"explicit"});}return rest;});
   assert.equal(marked,1);assert.deepEqual(imgs,baseline.spec.input[1].content.slice(1));
 }
 assert.equal(logs.filter(([name,p])=>name==="STYLIST_V2_SELECTOR_LATENCY"&&p.selectorCacheScope==="style_only").length,3);
 assert.doesNotMatch(JSON.stringify(logs),/private.invalid|[a-f0-9]{64}/);
});

test("production prefix is off by default and cannot activate on unsafe, uncertain, edited or QA routes",async()=>{
 const calls=[];
 const make=(overrides={})=>createOpenAiOutfitSelectorV2({env:{},productionPrefixEnabled:true,observationScope:hash("a"),logger:{},executeStructured:async spec=>{calls.push(spec.takeSelectorPrefix?.());return {selectedItemIds:["i0"]};},...overrides});
 const mutations=[
   x=>{x.selection.action="edit_outfit";},x=>{x.selection.intentSummary="party";},x=>{delete x.selection.context.groundingRequirements;},x=>{delete x.selection.context.activity;},x=>{delete x.selection.context.environment;},x=>{x.selection.context.activity.id="unknown";},x=>{x.selection.requestedConstraints=["bez potlace"];},x=>{x.selection.verifiedCoreGaps=["feet"];},x=>{x.selection.verifiedWardrobeGap={role:"feet"};},
   x=>{x.selection.verifiedTailoringGap=true;},x=>{x.selection.referenceItemIds=["i0"];},x=>{x.selection.context.weather={snapshot:{representativeTempC:20}};},
   x=>{x.selection.context.groundingRequirements={weatherRequired:true};},x=>{x.selection.context.environment="outdoor";},
   x=>{x.selection.context.terrain={surface:"trail"};},x=>{x.selection.intentSummary="black tie. Cestu neries.";},x=>{x.selection.intentSummary="black-tie. Cestu neries.";},x=>{x.selection.intentSummary="business_formal. Cestu neries.";},x=>{x.selection.intentSummary="Povinne spolocenske topanky. Cestu neries.";},x=>{x.selection.intentSummary="formalny pohovor. Cestu neries.";},x=>{x.selection.intentSummary="idem na turu. Cestu neries.";},x=>{x.selection.intentSummary="idem lyzovat. Cestu neries.";},
   x=>{x.visualEvidence=x.visualEvidence.slice(0,7);},x=>{x.visualEvidence[0].id="unowned";},x=>{x.visualEvidence[1].id=x.visualEvidence[0].id;},
 ];
 for(const mutate of mutations){const x=styleContext();mutate(x);await make().select(x);assert.equal(calls.at(-1),undefined);}
 const liveStyle=styleContext();liveStyle.selection.context.activity={id:"work_event"};delete liveStyle.selection.context.environment;
 await make().select(liveStyle);assert.ok(calls.at(-1));
 await make({productionPrefixEnabled:false}).select(styleContext());assert.equal(calls.at(-1),undefined);
 await make({observationScope:null}).select(styleContext());assert.equal(calls.at(-1),undefined);
 await make({takeSelectorQa:async()=>false}).select(styleContext());assert.equal(calls.at(-1),undefined);
 await make({takeSelectorQa:async()=>"prefix_C"}).select(styleContext());assert.equal(calls.at(-1),undefined);
 await make().select(styleContext(),{attempt:2,feedback:{source:"quality_judge"}});assert.equal(calls.at(-1),undefined);
 await make({env:{STYLIST_V2_COMPACT_INITIAL_SELECTOR:"true"}}).select(styleContext());assert.equal(calls.at(-1),undefined);
});


test("production cache-specific 400 falls back to one exact ordinary request; unrelated 400 and quota fail without a second request",async()=>{
 const {createOpenAiSimpleAgentExecutorV1}=require("../simple_stylist_agent_v1");
 const raw={selectedItemIds:["i0","i1","i2"],selectionReasons:[],compromises:[],missingWardrobeNeeds:[]};
 for(const [status,param,code,shouldFallback] of [[400,"prompt_cache_options.ttl","invalid_request_error",true],[400,"input","invalid_request_error",false],[429,null,"credit_balance_exhausted",false]]){
   const calls=[];
   const execute=createOpenAiSimpleAgentExecutorV1({feature:"stylist_v2_selector",logger:{},resolveOpenAISecret:()=>"fake",fetchImpl:async(_,req)=>{
     calls.push(JSON.parse(req.body));
     return calls.length===1 ? {ok:false,status,json:async()=>({error:{param,code,type:code}})} : {ok:true,status:200,json:async()=>({status:"completed",output_text:JSON.stringify(raw)})};
   }});
   const selector=createOpenAiOutfitSelectorV2({env:{},productionPrefixEnabled:true,observationScope:hash("a"),logger:{},executeStructured:execute});
   if(shouldFallback){
     assert.deepEqual(await selector.select(styleContext()),raw);assert.equal(calls.length,2);
     let expected;
     const baseline=createOpenAiOutfitSelectorV2({env:{},logger:{},executeStructured:async spec=>{expected=spec;return raw;}});
     await baseline.select(styleContext());
     assert.equal(Object.hasOwn(calls[1],"prompt_cache_options"),false);assert.deepEqual(calls[1].input,expected.input);
     assert.deepEqual(calls[1].text.format.schema,expected.schema);
   }else{await assert.rejects(selector.select(styleContext()));assert.equal(calls.length,1);}
   assert.deepEqual(calls[0].prompt_cache_options,{mode:"explicit",ttl:"30m"});
 }
});

test('all Terra switch preserves production prefix and cache-specific rejection falls back once to regular 5.6',async()=>{
 const {createOpenAiSimpleAgentExecutorV1}=require('../simple_stylist_agent_v1');
 const {createStylistModelRecoveryV2}=require('./stylist_model_deadline_v2');
 const raw={selectedItemIds:['i0','i1','i2'],selectionReasons:[],compromises:[],missingWardrobeNeeds:[]};
 for(const reject of [false,true]){
  const requests=[];let downgraded=false;
  const exec=createOpenAiSimpleAgentExecutorV1({feature:'stylist_v2_selector',logger:{},resolveOpenAISecret:()=>"fake",fetchImpl:async(_,req)=>{requests.push(JSON.parse(req.body));return reject&&requests.length===1?{ok:false,status:400,json:async()=>({error:{param:'prompt_cache_options.ttl',code:'invalid_request_error',type:'invalid_request_error'}})}:{ok:true,status:200,json:async()=>({status:'completed',output_text:JSON.stringify(raw)})};}});
  const wrapped=createStylistModelRecoveryV2({turnStartedAt:Date.now(),logger:{},onProductionTerraDowngrade:()=>{downgraded=true;}})(exec,{feature:'stylist_v2_selector',turnStartedAt:Date.now(),logger:{}});
  const selector=createOpenAiOutfitSelectorV2({newTerraEnabled:()=>!downgraded,productionPrefixEnabled:true,observationScope:hash('a'),logger:{},executeStructured:wrapped});
  assert.deepEqual(await selector.select(styleContext()),raw);assert.equal(requests[0].model,'gpt-6.1-terra');assert.deepEqual(requests[0].prompt_cache_options,{mode:'explicit',ttl:'30m'});
  if(reject){assert.equal(requests.length,2);assert.equal(requests[1].model,'gpt-5.6-terra');assert.equal(requests[1].prompt_cache_options,undefined);assert.equal(downgraded,true);}else{assert.equal(requests.length,1);assert.equal(downgraded,false);}
 }
});
