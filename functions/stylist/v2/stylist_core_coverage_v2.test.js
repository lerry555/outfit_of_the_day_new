"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {enrichIdentity}=require("../../wardrobe_ontology_v2");
const {recordCoreCoverageV2,copyCoreCoverageV2,verifiedCoreCoverageV2}=require("./stylist_core_coverage_v2");
const item=(id,type,extra={})=>({id,...enrichIdentity(type),...extra});
function proof(rows) {const items=structuredClone(rows);recordCoreCoverageV2(items,rows);return items;}
test("full body covers top and bottom; empty and accessory-only inventories are factual gaps",()=>{
 assert.deepEqual(verifiedCoreCoverageV2(proof([item("dress","dress"),item("shoe","sneakers")])).missing,[]);
 assert.deepEqual(verifiedCoreCoverageV2(proof([item("dress","dress")])).missing,["feet"]);
 assert.deepEqual(verifiedCoreCoverageV2(proof([])).missing,["upper_body","lower_body","feet"]);
 assert.deepEqual(verifiedCoreCoverageV2(proof([item("belt","belt")])).missing,["upper_body","lower_body","feet"]);
 assert.deepEqual(verifiedCoreCoverageV2(proof([item("shirt","t_shirt"),item("pants","trousers")]),{optionalFeet:true}).missing,[]);
});
test("proof cannot be forged by a clone, filtered array, unknown type, contradictory raw slot or changed inventory",()=>{
 const rows=[item("shirt","t_shirt"),item("pants","trousers")];const items=proof(rows);
 const cloned=structuredClone(items);assert.equal(verifiedCoreCoverageV2(cloned),null);
 assert.deepEqual(verifiedCoreCoverageV2(copyCoreCoverageV2(items,cloned)).missing,["feet"]);
 assert.equal(verifiedCoreCoverageV2(items.slice(0,1)),null);
 items[0].bodySlots=["feet"];assert.equal(verifiedCoreCoverageV2(items),null);
 for(const row of [{...rows[0],canonicalType:"unknown"},{...rows[0],bodySlots:["feet"]},{...rows[0],bodySlots:["upper_body","upper_body"]},{...rows[0],canonicalFamily:"footwear"},{...rows[0],category:"shoes"},{...rows[0],fieldConfidence:{canonicalType:0.2}}]) assert.equal(verifiedCoreCoverageV2(proof([row,rows[1]])),null);
});


test("verified physical gap survives only a subset of the original owned identities, not invented or altered candidates",()=>{
 const full=proof([item("shirt","t_shirt"),item("pants","trousers")]);
 assert.deepEqual(verifiedCoreCoverageV2(full,{candidates:[full[0]]}).missing,["feet"]);
 assert.equal(verifiedCoreCoverageV2(full,{candidates:[item("other","t_shirt")]}),null);
 assert.equal(verifiedCoreCoverageV2(full,{candidates:[{...full[0],bodySlots:["feet"]}]}),null);
 const complete=proof([...full,item("shoe","sneakers")]);
 assert.deepEqual(verifiedCoreCoverageV2(complete,{candidates:complete.slice(0,2)}).missing,[]);
});
