"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {wardrobeInventoryIntentV2:parse,wardrobeInventoryDecisionV2:decide}=require("./stylist_wardrobe_inventory_v2");
test("global wardrobe queries resolve categories from the shared ontology",()=>{
 const items=[{id:"s",canonicalType:"swim_shorts",name:"Plavecké šortky"},{id:"t",canonicalType:"shorts",name:"Čierne kraťasy"},{id:"j",canonicalType:"winter_jacket",name:"Zimná bunda"},{id:"h",canonicalType:"hoodie",name:"Čierna mikina"},{id:"r",canonicalType:"jeans",name:"Rifle"},{id:"coat",canonicalType:"overcoat",name:"Kabát"},{id:"tank",canonicalType:"tank_top",name:"Tielko"}];
 for(const [q,ids] of [["Mám vlastne v šatníku aj nejaké plavky?",["s"]],["Mám nejakú bundu v šatníku?",["j"]],["Ukáž mi mikiny zo šatníka",["h"]],["Mám v šatníku rifle?",["r"]],["Mám v šatníku nejaké košele?",[]]]){
  const intent=parse(q);assert.ok(intent,q);const d=decide(intent,items);
  assert.deepEqual(d.display.itemIds,ids,q);assert.equal(d.preserveActiveOutfit,true);assert.equal(d.suppressAutomaticShopping,true);
 }
});
test("wardrobe query does not misroute actual edit, shopping or outfit request",()=>{
 for(const q of ["Mám čo si obliecť zo šatníka?","Mám v šatníku plavky alebo mi nejaké kúp?","Vyber mi niečo zo šatníka.","Mám si dať do Tatier bundu zo šatníka?","Ukáž mi celý outfit zo šatníka.","Mám v šatníku plavky a potom mi vyber outfit"]){
  const intent=parse(q);assert.equal(intent,null,q);
 }
});
