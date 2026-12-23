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
