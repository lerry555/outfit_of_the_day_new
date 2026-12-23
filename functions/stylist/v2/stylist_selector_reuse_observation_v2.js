"use strict";

// Passive, bounded and instance-local. Records only digests in RAM; logs only
// fixed outcome/age categories. This measures opportunity, not a provider hit.
// A cold/different server may miss a real opportunity; never use it to bypass review.
const TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 256;
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function createSelectorReuseObserverV2({clock=Date.now,maxEntries=MAX_ENTRIES}={}) {
  const seen=new Map();
  return ({scope,prefix,full})=>{
    if (![scope,prefix,full].every(digest) || !Number.isSafeInteger(maxEntries) || maxEntries<1 || maxEntries>MAX_ENTRIES) return null;
    const now=clock();
    if (!Number.isSafeInteger(now)) return null;
    for (const [key,record] of seen) if(now<record.at || now-record.at>=TTL_MS) seen.delete(key);
    const key=scope+":"+prefix;
    const previous=seen.get(key);
    seen.delete(key);
    seen.set(key,{at:now,full});
    while(seen.size>maxEntries)seen.delete(seen.keys().next().value);
    if (!previous) return {potential:"not_seen_on_instance",ageBucket:null};
    const age=now-previous.at;
    return {potential:previous.full===full?"identical_input":"different_input",ageBucket:age<60_000?"under_1m":age<300_000?"1_to_5m":"5_to_30m"};
  };
}
const observeSelectorReuseV2 = createSelectorReuseObserverV2();
module.exports={createSelectorReuseObserverV2,observeSelectorReuseV2};
