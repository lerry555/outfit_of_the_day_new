"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {supplementalSizeFacts,mergeSizeEvidence,parseReturnedJson}=require("./public_product_sizes_v1");
const {sizeKey,exactProductEvidence}=require("./wishlist_web_v1_service");
const {productUrl}=require("../stylist/v2/stylist_partner_web_v2");
const RESERVED=productUrl("https://www.reserved.com/sk/sk/tricko-regular-fit-z-bavlny-4-999hl-08x");
const DECA=productUrl("https://www.decathlon.sk/p/panske-bavlnene-fitness-tricko-sportee-100-biele/303213/c227m8667940");
const html=data=>"<script>window['getProductData'] = function() { return "+JSON.stringify(data)+";};</script>";
test("public Reserved literal requires exact color SKU and explicit consistent per-size facts",()=>{
  const sizes=[{sku:"999HL-08X-S",sizeName:"S",isInStock:true,stock:true,stockQuantity:3},
    {sku:"999HL-08X-M",sizeName:"M",isInStock:false,stock:false,stockQuantity:0},
    {sku:"999HL-08X-L",sizeName:"L",isInStock:true,stock:true,stockQuantity:0},
    {sku:"999HL-99X-XL",sizeName:"XL",isInStock:true,stock:true,stockQuantity:2}];
  const data={sku:"999HL-08X",description:'A string with "quotes" and {braces}',sizes};
  assert.deepEqual(parseReturnedJson(html(data)),data);
  assert.deepEqual(supplementalSizeFacts(RESERVED,html(data),sizeKey).map(s=>[s.size,s.state]),[["S","met"],["M","unmet"],["L","unknown"]]);
  assert.deepEqual(supplementalSizeFacts(RESERVED,html({...data,sku:"999HL-99X"}),sizeKey),[]);
});
test("Decathlon visible size selector can discover assortment, never infer stock",()=>{
  const h='<div aria-busy="true"><fieldset aria-labelledby="variant-selector-size"><input type="radio" name="variant-c227m8667940" aria-label="Variant: S" aria-disabled="false"/><input type="radio" name="variant-c227m8667940" aria-label="Variant: M" aria-disabled="false"/><input type="radio" name="variant-other" aria-label="Variant: L"/></fieldset></div>';
  assert.deepEqual(supplementalSizeFacts(DECA,h,sizeKey),[{size:"S",state:"unknown",priceMinor:null},{size:"M",state:"unknown",priceMinor:null}]);
});
test("conflicting source stock votes fail closed; unknown does not erase consistent stock or price",()=>{
  assert.deepEqual(mergeSizeEvidence([{size:"M",state:"met",priceMinor:800}],[{size:"M",state:"unmet",priceMinor:null}]),[{size:"M",state:"unknown",priceMinor:800}]);
  assert.deepEqual(mergeSizeEvidence([{size:"M",state:"met",priceMinor:800}],[{size:"M",state:"unknown",priceMinor:null}]),[{size:"M",state:"met",priceMinor:800}]);
});
test("actual PDP JSON-LD identity must be verified before trusting supplemental sizes",()=>{
  const h=html({sku:"999HL-08X",sizes:[{sku:"999HL-08X-M",sizeName:"M",isInStock:true,stock:true,stockQuantity:2}]});
  assert.equal(exactProductEvidence(RESERVED,h).ok,false);
  const pdp='<script type="application/ld+json">'+JSON.stringify({"@type":"Product",url:RESERVED.url,name:"Tričko",image:"https://static.reserved.com/one.jpg",offers:{"@type":"Offer",price:"8.99",priceCurrency:"EUR"}})+'</script>'+h;
  const facts=exactProductEvidence(RESERVED,pdp);
  assert.equal(facts.ok,true);
  assert.equal(facts.sizeFacts[0].state,"met");
});
