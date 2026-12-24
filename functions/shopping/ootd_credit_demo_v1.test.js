"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createCreditDemoService,createMemoryCreditDemoRepository}=require("./ootd_credit_demo_v1");
function setup(){
  const svc=createCreditDemoService({repository:createMemoryCreditDemoRepository(),ownerUid:"owner",enabled:true});
  const auth={uid:"owner"};
  let state;
  return {svc,auth,async get(){return state=await svc.dispatch(auth,{operation:"GET"});},
    async do(operation,data={}){return state=await svc.dispatch(auth,{operation,revision:state.revision,...data});}};
}
test("owner-only, default disabled and no real payment or premium operation",async()=>{
  const {svc,auth,get,do:run}=setup(); await get();
  await assert.rejects(svc.dispatch(null,{operation:"GET"}),{code:"UNAUTHENTICATED"});
  await assert.rejects(svc.dispatch({uid:"other"},{operation:"GET"}),{code:"PILOT_DISABLED"});
  const off=createCreditDemoService({repository:createMemoryCreditDemoRepository(),ownerUid:"owner"});
  await assert.rejects(off.dispatch(auth,{operation:"GET"}),{code:"PILOT_DISABLED"});
  await assert.rejects(run("PAYMENT_CONFIRMED",{uid:"other",amountMinor:100000}),{code:"INVALID_OPERATION"});
});
test("50 direct users renew monthly, pending until settlement, no downstream or arbitrary amount",async()=>{
  const {get,do:run}=setup(); const first=await get();
  assert.equal(first.availableMinor,0);
  await run("SET_COUNT",{count:50}); const pending=await run("RENEW",{amountMinor:999999,uid:"other"});
  assert.equal(pending.pendingMinor,5000);assert.equal(pending.availableMinor,0);
  const settled=await run("SETTLE");assert.equal(settled.availableMinor,5000);assert.equal(settled.pendingMinor,0);
  await run("RENEW"); const second=await run("SETTLE");assert.equal(second.availableMinor,10000);
  assert.equal(second.ownCode,first.ownCode);
});
test("support changes only after renewal, own and bogus codes rejected, no chain",async()=>{
  const {get,do:run}=setup();const first=await get();
  await assert.rejects(run("SET_SUPPORT",{code:first.ownCode}),{code:"SELF_REFERRAL"});
  await assert.rejects(run("SET_SUPPORT",{code:"RANDOM"}),{code:"INVALID_CODE"});
  await run("SET_SUPPORT",{code:"demo-berta"});const firstRenew=await run("RENEW");
  assert.equal(firstRenew.supportLastCycle,"DEMO-BERTA");
  const change=await run("SET_SUPPORT",{code:"DEMO-CYRIL"});
  assert.equal(change.supportLastCycle,"DEMO-BERTA");assert.equal(change.nextSupportCode,"DEMO-CYRIL");
  const renewal=await run("RENEW");assert.equal(renewal.supportLastCycle,"DEMO-CYRIL");assert.equal(renewal.pendingMinor,400);
  const settled=await run("SETTLE");assert.deepEqual(settled.supportPaidMinor,{"DEMO-BERTA":100,"DEMO-CYRIL":100});
  await run("SET_SUPPORT",{code:null});assert.equal((await run("RENEW")).supportLastCycle,null);
});
test("refund before settlement, refund after redemption creates debt, no overspending",async()=>{
  const {get,do:run}=setup();await get();await run("SET_COUNT",{count:5});await run("RENEW");
  assert.equal((await run("REFUND")).pendingMinor,400);
  await run("SETTLE");
  await assert.rejects(run("REDEEM",{storeId:"flex",amountMinor:500}),{code:"INSUFFICIENT"});
  await run("RENEW");await run("SETTLE");
  const redeemed=await run("REDEEM",{storeId:"flex",amountMinor:900});
  assert.equal(redeemed.availableMinor,0);assert.equal(redeemed.history[0].voucherRef.startsWith("SIM-"),true);
  const reversed=await run("REFUND");assert.equal(reversed.availableMinor,0);assert.equal(reversed.debtMinor,100);
  await run("RENEW");assert.equal((await run("SETTLE")).availableMinor,400);
});
test("fixed 20-euro voucher cannot be redeemed with 10; flexible voucher can",async()=>{
  const {get,do:run}=setup();await get();await run("SET_COUNT",{count:10});await run("RENEW");await run("SETTLE");
  await assert.rejects(run("REDEEM",{storeId:"fixed",amountMinor:1000}),{code:"INVALID_VOUCHER"});
  await assert.rejects(run("REDEEM",{storeId:"fixed",amountMinor:2000}),{code:"INSUFFICIENT"});
  await assert.rejects(run("REDEEM",{storeId:"flex",amountMinor:-1000}),{code:"INVALID_VOUCHER"});
  assert.equal((await run("REDEEM",{storeId:"flex",amountMinor:1000})).availableMinor,0);
});
test("stale repeated or simultaneous renewal cannot double credit; reset keeps revision/code",async()=>{
  const {svc,auth,get,do:run}=setup();let state=await get();
  const data={operation:"RENEW",revision:state.revision};
  const results=await Promise.allSettled([svc.dispatch(auth,data),svc.dispatch(auth,data)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  state=await get();assert.equal(state.pendingMinor,200);assert.equal(state.cycle,1);
  const reset=await run("RESET");assert.equal(reset.ownCode,state.ownCode);assert.equal(reset.revision,state.revision+1);
  assert.equal(reset.pendingMinor,0);
});
