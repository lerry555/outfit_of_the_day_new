"use strict";
const crypto = require("node:crypto");
// No real billing, user balances, partner API or issuable voucher in this module.
const REWARD_MINOR = 100;
const MAX_CYCLES = 36;
const MAX_REDEMPTIONS = 100;
const FRIEND_CODES = ["DEMO-BERTA", "DEMO-CYRIL"];
const STORES = [
  {id:"flex", name:"Demo butik", minimumMinor:500, stepMinor:100, fixedMinor:null},
  {id:"fixed", name:"Demo šport", minimumMinor:2000, stepMinor:2000, fixedMinor:2000},
];
class CreditDemoError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new CreditDemoError(code); };
const clone = value => JSON.parse(JSON.stringify(value));
function newState(code = "DEMO-" + crypto.randomBytes(5).toString("hex").toUpperCase()) {
  return {version:1, revision:0, code, nextSupport:null, count:2, cycles:[], redemptions:[]};
}
function totals(state) {
  let confirmed = 0, pending = 0, refunded = 0, spent = 0;
  let paidCount = 0;
  for(const entry of state.cycles) {
    const gross = entry.count * REWARD_MINOR;
    const returned = entry.refunded * REWARD_MINOR;
    refunded += returned;
    if(entry.settled) confirmed += gross - returned;
    else pending += gross - returned;
    paidCount += entry.count - entry.refunded;
  }
  for(const entry of state.redemptions) spent += entry.amountMinor;
  const net = confirmed - spent;
  return {availableMinor:Math.max(0, net), debtMinor:Math.max(0,-net), pendingMinor:pending,
    confirmedMinor:confirmed, refundedMinor:refunded, spentMinor:spent, paidCount};
}
function project(state) {
  const last = state.cycles.at(-1);
  const history = [];
  const supportPaidMinor = Object.fromEntries(FRIEND_CODES.map(code=>[code,0]));
  for(const c of state.cycles) {
    if(c.settled&&FRIEND_CODES.includes(c.supportCode))supportPaidMinor[c.supportCode]+=REWARD_MINOR;
    if(c.count) history.push({id:"earn-"+c.cycle, cycle:c.cycle, type:c.settled?"earned":"pending", amountMinor:c.count*REWARD_MINOR,
      count:c.count, order:c.order});
    if(c.refunded) history.push({id:"refund-"+c.cycle, cycle:c.cycle, type:"refund", amountMinor:-c.refunded*REWARD_MINOR,
      count:c.refunded, order:c.refundOrder});
  }
  for(const r of state.redemptions) history.push({id:r.id,cycle:r.cycle,type:"redeem",amountMinor:-r.amountMinor,storeId:r.storeId,
    voucherRef:r.id,order:r.order});
  history.sort((a,b)=>b.order-a.order);
  return {demo:true, currency:"EUR", revision:state.revision, ownCode:state.code, nextSupportCode:state.nextSupport,
    supportLastCycle:last?.supportCode??null, simulatedSubscriberCount:state.count, cycle:last?.cycle??0,
    rewardMinor:REWARD_MINOR, sampleSupportCodes:FRIEND_CODES, stores:STORES,
    canRefund:state.cycles.some(c=>c.count>c.refunded),
    canSettle:state.cycles.some(c=>!c.settled), canRenew:state.cycles.length<MAX_CYCLES,
    supportPaidMinor, ...totals(state), history};
}
function mutate(state, data) {
  // Optimistic version on every command: network retries and parallel devices
  // cannot reapply a renewal, refund, or redemption against the same snapshot.
  if(!Number.isSafeInteger(data?.revision)||data.revision!==state.revision) fail("STALE");
  const next=clone(state);
  next.revision++;
  switch(data.operation) {
    case "SET_SUPPORT": {
      if(data.code===null||data.code==="") next.nextSupport=null;
      else {
        if(typeof data.code!=="string"||data.code.length>40)fail("INVALID_CODE");
        const code=data.code.trim().toUpperCase();
        if(code===state.code)fail("SELF_REFERRAL");
        if(!FRIEND_CODES.includes(code))fail("INVALID_CODE");
        next.nextSupport=code;
      }
      break;
    }
    case "SET_COUNT":
      if(!Number.isSafeInteger(data.count)||data.count<0||data.count>50)fail("INVALID_COUNT");
      next.count=data.count; break;
    case "RENEW":
      if(next.cycles.length>=MAX_CYCLES)fail("DEMO_LIMIT");
      // One paid cycle for each direct simulated subscriber; no downstream rewards.
      next.cycles.push({cycle:next.cycles.length+1,count:next.count,refunded:0,settled:false,
        supportCode:next.nextSupport,order:next.revision,refundOrder:0});
      break;
    case "SETTLE":
      if(!next.cycles.some(c=>!c.settled))fail("NOTHING_PENDING");
      for(const cycle of next.cycles) cycle.settled=true;
      break;
    case "REFUND": {
      const cycle=[...next.cycles].reverse().find(c=>c.count>c.refunded);
      if(!cycle)fail("NOTHING_TO_REFUND");
      cycle.refunded++; cycle.refundOrder=next.revision; break;
    }
    case "REDEEM": {
      const store=STORES.find(s=>s.id===data.storeId);
      const amount=data.amountMinor;
      if(!store||!Number.isSafeInteger(amount)||amount<store.minimumMinor||
        amount%store.stepMinor!==0||(store.fixedMinor!==null&&amount!==store.fixedMinor))fail("INVALID_VOUCHER");
      if(totals(next).availableMinor<amount)fail("INSUFFICIENT");
      if(next.redemptions.length>=MAX_REDEMPTIONS)fail("DEMO_LIMIT");
      // An opaque, deliberately unusable demo reference; never a merchant code.
      next.redemptions.push({id:"SIM-"+next.revision,cycle:next.cycles.length,storeId:store.id,
        amountMinor:amount,order:next.revision}); break;
    }
    case "RESET": {
      // Preserve the owner's demo code and monotonically increasing revision.
      return {...newState(state.code),revision:next.revision};
    }
    default:fail("INVALID_OPERATION");
  }
  return next;
}
function createMemoryCreditDemoRepository() {
  const states=new Map();
  return {async transact(uid, action) {
    const state=states.get(uid)??newState();
    const next=action(clone(state));
    states.set(uid,clone(next));
    return clone(next);
  }};
}
function createFirestoreCreditDemoRepository(db) {
  return {async transact(uid,action) {
    // Deliberately outside /users/**: all clients are denied this collection.
    const ref=db.collection("ootdCreditDemoV1Owners").doc(uid);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref);
      const state=snap.exists?snap.data():newState();
      if(state.version!==1)fail("INVALID_STATE");
      const next=action(state);
      if(!snap.exists||next!==state)tx.set(ref,next);
      return next;
    });
  }};
}
function createCreditDemoService({repository, ownerUid, enabled=false}) {
  return {async dispatch(auth, data) {
    const uid=auth?.uid;
    if(!uid)fail("UNAUTHENTICATED");
    if(!enabled||!ownerUid||uid!==ownerUid)fail("PILOT_DISABLED");
    if(!data||typeof data!=="object"||Array.isArray(data))fail("INVALID_OPERATION");
    return project(await repository.transact(uid, state=>data.operation==="GET"?state:mutate(state,data)));
  }};
}
module.exports={CreditDemoError,createCreditDemoService,createFirestoreCreditDemoRepository,
  createMemoryCreditDemoRepository,newState,mutate,project,totals};
