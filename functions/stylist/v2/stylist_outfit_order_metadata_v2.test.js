"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {sortStylistItemIdsV2} = require("./stylist_outfit_order_v2");

test("canonical layer metadata outranks generic upper_body when layerPosition is missing", () => {
  const items = [
    {id: "tee", category: "tops", canonicalType: "t_shirt", bodySlots: ["upper_body"]},
    {id: "hoodie", category: "tops", canonicalType: "hoodie", bodySlots: ["upper_body"]},
    {id: "jacket", category: "tops", canonicalType: "jacket", bodySlots: ["upper_body"]},
    {id: "pants", category: "bottoms", canonicalType: "pants", bodySlots: ["lower_body"]},
    {id: "shoes", category: "footwear", canonicalType: "sneakers", bodySlots: ["feet"]},
  ];

  assert.deepEqual(
    sortStylistItemIdsV2(["tee", "shoes", "jacket", "pants", "hoodie"], items),
    ["jacket", "hoodie", "tee", "pants", "shoes"],
  );
});

test("lower-body and feet outer-layer metadata cannot make them precede a hoodie or tee", () => {
  const items = [
    {id:"jeans",canonicalType:"jeans",layerPosition:"outer",bodySlots:["lower_body"]},
    {id:"jacket",canonicalType:"winter_jacket",layerPosition:"outer",bodySlots:["upper_body"]},
    {id:"hoodie",canonicalType:"hoodie",layerPosition:"mid",bodySlots:["upper_body"]},
    {id:"tee",canonicalType:"t_shirt",layerPosition:"base",bodySlots:["upper_body"]},
    {id:"boots",canonicalType:"boots",layerPosition:"outer",bodySlots:["feet"]},
  ];
  assert.deepEqual(sortStylistItemIdsV2(items.map(item=>item.id),items),["jacket","hoodie","tee","jeans","boots"]);
});
