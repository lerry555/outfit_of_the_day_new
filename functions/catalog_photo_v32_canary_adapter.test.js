"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createV32CanaryAdapter}=require("./catalog_photo_v32_canary_adapter");
test("V3.2 adapter is disabled by default and has no import dispatch",()=>assert.throws(()=>createV32CanaryAdapter()));
test("V3.2 adapter rejects an incomplete request before transport",async()=>{let called=0;const a=createV32CanaryAdapter({enabled:true,transport:{validate:async()=>{called++;return {}}}});await assert.rejects(a.validate({}));assert.equal(called,0)});
test("V3.2 adapter rejects invalid provider schema without retry",async()=>{let called=0;const a=createV32CanaryAdapter({enabled:true,transport:{validate:async()=>{called++;return {observation:{}}}}});await assert.rejects(a.validate({requestId:"r",source:"a",candidate:"b",promptKind:"FIRST"}));assert.equal(called,1)});
