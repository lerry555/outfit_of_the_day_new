"use strict";

const {createHash, randomUUID} = require("node:crypto");
const {productUrl, verifiedImage, jsonProducts, readBoundedHtml, deadline, safeText} =
  require("../stylist/v2/stylist_partner_web_v2");

const {supplementalSizeFacts,mergeSizeEvidence}=require("./public_product_sizes_v1");

const MAX_ITEMS = 20;
const MAX_FETCH_PER_DAY = 120;
const REFRESH_MS = 15 * 60 * 1000;
const POLL_MS = 4 * 60 * 60 * 1000;
const FRESH_MS = 8 * 60 * 60 * 1000;
const LEASE_MS = 30 * 1000;
const GET_MS = 5000;
const COLLECTION = "wishlistWebV1Owners";

class WishlistWebError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new WishlistWebError(code); };
const list = value => Array.isArray(value) ? value : value == null ? [] : [value];
const fold = value => String(value ?? "").normalize("NFC").trim().toLowerCase();
const copy = value => structuredClone(value);
const hash = value => createHash("sha256").update(value).digest("hex");
function sizeKey(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  let key = String(value).normalize("NFC").trim().toUpperCase().replace(/\s+/g," ").replace(/,/g,".");
  // Normalize only the explicitly equivalent European size notation. UK/US
  // are not mapped to EU, nor are alpha and numeric sizes inferred.
  key = key.replace(/^EU\s*(?=\d)/,"").replace(/(?<=\d)\s*EU$/,"");
  if (!key || key.length > 30 || !/^[A-Z0-9][A-Z0-9 .\/-]*$/.test(key)) return null;
  return key;
}
function moneyMinor(value) {
  if (value == null || !/^\d{1,5}(?:\.\d{1,2})?$/.test(String(value))) return null;
  const [whole, fraction=""] = String(value).split(".");
  const cents = Number(whole)*100 + Number(fraction.padEnd(2,"0"));
  return cents > 0 && cents <= 1_000_000 ? cents : null;
}
function canonicalIdentifier(candidate) {
  const path = new URL(candidate.url).pathname.replace(/\/$/,"").toLowerCase();
  // These store-specific path identities include the model/colour key,
  // not a generic model or family stripped of its colour suffix.
  const key = candidate.store.id === "reserved_sk" ? path.match(/([a-z0-9]{5}-[a-z0-9]{3})$/)?.[1] :
    candidate.store.id === "hm_sk" ? path.match(/(\d+)\.html$/)?.[1] :
    candidate.store.id === "sportisimo_sk" ? path.match(/\/(\d+)$/)?.[1] :
    path.match(/\/(\d+\/[a-z0-9]+)$/)?.[1] || path.match(/^\/p\/(\d+-\d+)-/)?.[1] || path;
  return hash(candidate.store.id+"|"+key);
}
function knownAvailability(value) {
  if (typeof value !== "string") return "unknown";
  if (/^https?:\/\/schema\.org\/InStock$/i.test(value)) return "met";
  if (/^https?:\/\/schema\.org\/(?:OutOfStock|SoldOut|Discontinued)$/i.test(value)) return "unmet";
  return "unknown";
}
function uniqueKnown(values) {
  return values.length && values.every(v => v != null && v === values[0]) ? values[0] : null;
}
function exactProductEvidence(candidate, html) {
  const products = [...new Map(jsonProducts(html).map(p=>[JSON.stringify(p),p])).values()];
  const urls = p=>[p.url,...list(p.offers).map(o=>o?.url)].filter(v=>typeof v==="string");
  const matches = products.filter(p=>urls(p).some(u=>{const parsed=productUrl(u,[candidate.store]);return parsed&&canonicalIdentifier(parsed)===canonicalIdentifier(candidate);}));
  // Deliberately do not infer another product/variant from its name or even
  // from a single structured product whose canonical link is not proven.
  if (!matches.length) return {ok:false, ambiguous:products.length>1};
  if (matches.length!==1) return {ok:false, ambiguous:true};
  const p = matches[0], name = safeText(p.name);
  if (!name) return {ok:false};
  const colours = [...new Set(list(p.color).filter(v=>typeof v==="string").map(v=>safeText(v,70)).filter(Boolean))];
  if (colours.length>1) return {ok:false,ambiguous:true};
  const allOffers=list(p.offers).filter(o=>o && typeof o==="object" && !list(o["@type"]).includes("AggregateOffer"));
  const offerColours = [...new Set(allOffers.map(o=>safeText(o.itemOffered?.color,70)).filter(Boolean).map(fold))];
  if (offerColours.length>1 || (colours.length && offerColours.length && fold(colours[0])!==offerColours[0])) {
    return {ok:false,ambiguous:true};
  }
  const color=colours[0] || safeText(allOffers.find(o=>safeText(o.itemOffered?.color,70))?.itemOffered?.color,70) || null;
  // A Decathlon group-only URL without an explicit colour may switch to
  // another default variant. Require the exact variant link instead.
  if(candidate.store.id==="decathlon_sk"&&!color) {
    const path=new URL(candidate.url).pathname.replace(/\/$/,"");
    if(!/\/\d+\/[a-z0-9]+$/i.test(path)&&!/^\/p\/\d+-\d+-/.test(path))return {ok:false,ambiguous:true};
  }
  const images=list(p.image).map(i=>typeof i==="string"?i:i?.contentUrl||i?.url).map(i=>verifiedImage(i,candidate.store)).filter(Boolean);
  const observed=allOffers.map(o=>{
    const specification=o.priceSpecification?.["@type"]==="UnitPriceSpecification"?o.priceSpecification:{};
    const price=(o.priceCurrency??specification.priceCurrency)==="EUR" ? moneyMinor(o.price??specification.price) : null;
    // Product-level size is only a fallback where it is explicit. Never
    // translate general product in-stock availability to an arbitrary size.
    const size=sizeKey(o.itemOffered?.size??o.size??p.size);
    return {size,price,availability:knownAvailability(o.availability)};
  });
  const priceMinor=uniqueKnown(observed.map(o=>o.price));
  const sizeGroups=new Map();
  for(const obs of observed) {
    if(!obs.size) continue;
    if(!sizeGroups.has(obs.size))sizeGroups.set(obs.size,[]);
    sizeGroups.get(obs.size).push(obs);
  }
  const sizeFacts=[...sizeGroups].slice(0,100).map(([size, rows])=>({
    size, state:uniqueKnown(rows.map(r=>r.availability))??"unknown",
    priceMinor:uniqueKnown(rows.map(r=>r.price)),
  }));
  return {
    ok:true,name,color,imageUrl:images[0]??null,priceMinor,
    sizeFacts:mergeSizeEvidence(sizeFacts,supplementalSizeFacts(candidate,html,sizeKey)),
    // Optional stable structured identity anchors must never drift silently.
    identity:{color:color?fold(color):null,sku:safeText(p.sku,100)||null,
      productId:safeText(p.productID,100)||null},
  };
}
async function verifyWishlistUrl(candidate,{fetchImpl=fetch,verifyMs=GET_MS}={}) {
  try {
    return await deadline(async signal=>{
      const response=await fetchImpl(candidate.url,{
        method:"GET",redirect:"manual",signal,
        headers:{accept:"text/html,application/xhtml+xml","accept-language":"sk-SK,sk;q=0.9"},
      });
      if(response.url && productUrl(response.url,[candidate.store])?.url!==candidate.url)return {ok:false};
      if([401,403].includes(response.status))return {ok:false,blocked:true};
      const html=await readBoundedHtml(response);
      return html?exactProductEvidence(candidate,html):{ok:false};
    },verifyMs);
  }catch(_){return {ok:false};}
}
function normalizeEvidence(old, facts) {
  if (!facts?.ok) return null;
  // A page whose known colour or explicit SKU identity changes is not the
  // same saved product. Missing previously-known identity is uncertainty.
  for (const k of ["color","sku","productId"]) {
    if(old?.identity?.[k] && fold(old.identity[k])!==fold(facts.identity?.[k])) return null;
  }
  return facts;
}
function fresh(item, now) {
  return !!item.facts && item.lastAttemptSucceeded===true &&
    Number.isFinite(item.checkedAt) && now-item.checkedAt<=FRESH_MS;
}
function selectedPrice(item) {
  const evidence=item.facts;
  if(!evidence)return null;
  const sizePrice=item.size&&evidence.sizeFacts.find(s=>s.size===item.size)?.priceMinor;
  return sizePrice??evidence.priceMinor??null;
}
function evaluate(item, now) {
  const priceMinor=selectedPrice(item);
  const valid=fresh(item,now);
  const priceState=!item.enabled||item.targetPriceMinor==null?"off":
    !valid||priceMinor==null?"unknown":priceMinor<=item.targetPriceMinor?"met":"unmet";
  const sizeState=!item.enabled||!item.size?"off":!valid?"unknown":
    item.facts.sizeFacts.find(s=>s.size===item.size)?.state??"unknown";
  const active=[priceState,sizeState].filter(state=>state!=="off");
  const status=!active.length?"neutral":active.every(s=>s==="met")?"green":
    active.some(s=>s==="met")?"amber":active.every(s=>s==="unmet")?"red":"unknown";
  return {priceMinor,priceState,sizeState,status,stale:!valid};
}
function sanitizedPreview(value,candidate) {
  const name=safeText(value?.name,180),imageUrl=verifiedImage(value?.imageUrl,candidate.store);
  return name||imageUrl?{name:name||null,imageUrl:imageUrl||null}:null;
}
function publicItem(item, now) {
  const state=evaluate(item,now);
  return {
    itemId:item.itemId, url:item.url, name:item.facts?.name||item.preview?.name||"Produkt z "+item.store,
    store:item.store,imageUrl:item.facts?item.facts.imageUrl:(item.preview?.imageUrl??null), color:item.facts?.color??null,
    previewOnly:!item.facts&&!!item.preview,
    currency:"EUR", size:item.size??null,targetPriceMinor:item.targetPriceMinor??null,
    enabled:item.enabled===true, ...state, checkedAt:item.checkedAt??null,
    lastAttemptAt:item.lastAttemptAt??null, pollingSuspended:item.pollingSuspended===true,
    nextManualRefreshAt:item.lastAttemptAt==null?null:item.lastAttemptAt+REFRESH_MS, highlight:item.highlight===true&&state.status==="green",
    availableSizes:state.stale?[]:(item.facts?.sizeFacts||[]).filter(s=>s.state==="met").map(s=>s.size),
    knownSizes:(item.facts?.sizeFacts||[]).map(s=>s.size),
  };
}
const euro = n => (n/100).toFixed(2).replace(".",",")+" \u20ac";
function notificationFor(item, priceNew, sizeNew, current) {
  if(!priceNew&&!sizeNew)return null;
  const name=item.facts?.name||"Produkt z "+item.store;
  let title,body;
  if(current.status==="green"&&item.size&&item.targetPriceMinor!=null) {
    title="Veľkosť "+item.size+" skladom za "+euro(current.priceMinor);
    body=name+": veľkosť "+item.size+" je skladom a cena "+euro(current.priceMinor)+" je v tvojom limite "+euro(item.targetPriceMinor)+".";
  } else if(sizeNew) {
    title="Veľkosť "+item.size+" je skladom";
    body=name+": ve\u013ekos\u0165 "+item.size+" je dostupn\u00e1.";
    if(current.priceState==="unmet")body+=" Cena "+euro(current.priceMinor)+" je zatia\u013e nad tvoj\u00edm cie\u013eom "+euro(item.targetPriceMinor)+".";
    else if(current.priceState==="unknown")body+=" Aktu\u00e1lnu cenu zatia\u013e nevieme overi\u0165.";
  } else {
    title="Cena je "+euro(current.priceMinor);
    body=name+": cena je "+euro(current.priceMinor)+", v tvojom limite "+euro(item.targetPriceMinor)+".";
    if(current.sizeState==="unmet")body+=" Ve\u013ekos\u0165 "+item.size+" e\u0161te nie je dostupn\u00e1.";
    else if(current.sizeState==="unknown")body+=" Dostupnos\u0165 ve\u013ekosti "+item.size+" zatia\u013e nevieme overi\u0165.";
  }
  return {title,body,imageUrl:item.facts?.imageUrl??null};
}
function applyFacts(item, facts, now, {allowAlert=true}={}) {
  const next=copy(item), accepted=normalizeEvidence(item.facts,facts);
  next.lease=null;
  next.pendingAdd=false;
  next.lastAttemptSucceeded=!!accepted;
  if(!accepted){if(facts?.blocked===true)next.pollingSuspended=true;return next;}
  next.pollingSuspended=false;
  next.facts=accepted;
  next.checkedAt=now;
  const current=evaluate(next,now);
  const priceNew=current.priceState==="met" && item.reliablePrice!=="met";
  const sizeNew=current.sizeState==="met" && item.reliableSize!=="met";
  if(["met","unmet"].includes(current.priceState))next.reliablePrice=current.priceState;
  if(["met","unmet"].includes(current.sizeState))next.reliableSize=current.sizeState;
  if(current.status!=="green")next.highlight=false;
  if(allowAlert&&item.enabled&&(priceNew||sizeNew)) {
    const notification=notificationFor(next,priceNew,sizeNew,current);
    // Persist one combined transition receipt; stale source data never creates
    // a duplicate because unknown never overwrites the last reliable state.
    next.highlight=current.status==="green";
    next.event={
      ...notification,eventId:randomUUID(),status:"pending",settingsRevision:next.settingsRevision,
      priceNew,sizeNew,createdAt:now,attempts:0,nextAttemptAt:now,
    };
  }
  return next;
}
function updateSettings(item, data, now) {
  if(typeof data.enabled!=="boolean")fail("INVALID_SETTINGS");
  const price=data.targetPriceMinor??null;
  if(price!==null&&(!Number.isInteger(price)||price<1||price>1_000_000))fail("INVALID_PRICE");
  const size=data.size==null||data.size===""?null:sizeKey(data.size);
  if(data.size!=null&&data.size!==""&&!size)fail("INVALID_SIZE");
  if(data.enabled&&price==null&&!size)fail("NO_CONDITIONS");
  if(item.enabled===data.enabled&&item.targetPriceMinor===price&&item.size===size)return item;
  const next={...item,enabled:data.enabled,targetPriceMinor:price,size,
    settingsRevision:item.settingsRevision+1,highlight:false,event:null};
  // Baseline current verified facts without announcing an artificial change.
  const current=evaluate(next,now);
  // Updating the other condition while the source is stale must not erase
  // the last reliable evidence for an unchanged condition and re-notify.
  const sameSize=item.enabled&&next.enabled&&item.size===next.size;
  const samePrice=sameSize&&item.targetPriceMinor===next.targetPriceMinor;
  next.reliablePrice=samePrice&&current.priceState==="unknown"?item.reliablePrice:current.priceState;
  next.reliableSize=sameSize&&current.sizeState==="unknown"?item.reliableSize:current.sizeState;
  return next;
}
function initialState() {return {items:[], day:null, fetchCount:0};}
function createFirestoreWishlistWebRepository(db) {
  const ref=uid=>db.collection(COLLECTION).doc(uid);
  return {
    async read(uid) {const s=await ref(uid).get();return s.exists?s.data():initialState();},
    async mutate(uid,fn) {
      return db.runTransaction(async tx=>{
        const target=ref(uid),s=await tx.get(target);
        const state=s.exists?s.data():initialState();
        const result=fn(state);
        if(result.write!==false) tx.set(target,state);
        return result.value;
      });
    },
  };
}
function createMemoryWishlistWebRepository() {
  const values=new Map();let chain=Promise.resolve();
  return {
    async read(uid){return copy(values.get(uid)||initialState());},
    async mutate(uid,fn){
      const task=chain.then(()=>{
        const state=copy(values.get(uid)||initialState());
        const result=fn(state);
        if(result.write!==false)values.set(uid,state);
        return copy(result.value);
      });
      chain=task.catch(()=>{});return task;
    },
  };
}
const output=value=>({value,write:false});
const changed=value=>({value,write:true});
const getItem=(state,id)=>state.items.find(i=>i.itemId===id);
const validItemId=id=>typeof id==="string"&&/^[a-f0-9]{64}$/.test(id);
function consume(state,now) {
  const day=new Date(now).toISOString().slice(0,10);
  if(state.day!==day){state.day=day;state.fetchCount=0;}
  if(!Number.isInteger(state.fetchCount)||state.fetchCount<0||state.fetchCount>=MAX_FETCH_PER_DAY)return false;
  state.fetchCount++;return true;
}
function createWishlistWebService({repository,ownerUid,pilotEnabled=false,pollingEnabled=false,
  verify=verifyWishlistUrl,notify=async()=>{},clock=Date.now,logger=console}) {
  const authorized=uid=>pilotEnabled===true&&!!ownerUid&&uid===ownerUid;
  async function sendPending(uid,itemId) {
    const claim=await repository.mutate(uid,state=>{
      const i=getItem(state,itemId);
      if(!i?.enabled||i.event?.status!=="pending"||i.event.settingsRevision!==i.settingsRevision||
          (i.event.nextAttemptAt||0)>clock())return output(null);
      const current=evaluate(i,clock());
      const relevant=[i.event.priceNew?current.priceState:null,i.event.sizeNew?current.sizeState:null].filter(Boolean);
      if(relevant.some(s=>s==="unmet")){i.event.status="obsolete";return changed(null);}
      if(relevant.some(s=>s!=="met"))return output(null);
      const notification=notificationFor(i,i.event.priceNew,i.event.sizeNew,current);
      const event={...i.event,...notification,attempts:(i.event.attempts||0)+1};
      i.event={...event,status:"claimed"};
      return changed(event);
    });
    if(!claim)return false;
    // Once claimed an uncertain FCM attempt is never replayed. Only explicit
    // zero-delivery outcomes can go pending again, using the same stable ID.
    const snapshot=await repository.read(uid), i=getItem(snapshot,itemId);
    if(!i?.enabled||i.event?.eventId!==claim.eventId||i.settingsRevision!==claim.settingsRevision)return false;
    let outcome="uncertain";
    try {
      outcome=await deadline(()=>notify(uid,itemId,claim),10000);
      // Injection-friendly: a completed notifier without an outcome is
      // treated as dispatched, no replay.
      if(outcome==null)outcome="delivered";
    } catch(_) {logger?.warn?.("WISHLIST_WEB_NOTIFICATION_UNCERTAIN");}
    if(!["delivered","retry","skipped","uncertain"].includes(outcome))outcome="uncertain";
    await repository.mutate(uid,state=>{
      const current=getItem(state,itemId);
      if(!current?.enabled||current.event?.eventId!==claim.eventId||
          current.event.status!=="claimed"||current.settingsRevision!==claim.settingsRevision)return output(false);
      current.event.status=outcome==="retry"&&claim.attempts<3?"pending":outcome==="retry"?"skipped":outcome;
      current.event.nextAttemptAt=current.event.status==="pending"?clock()+30*60*1000:null;
      return changed(true);
    });
    logger?.info?.("WISHLIST_WEB_NOTIFICATION_RESULT",{outcome,attempt:claim.attempts});
    return outcome==="delivered";
  }
  async function refresh(uid,itemId,{kind="manual",candidate=null,preview=null}={}) {
    const now=clock(), token=randomUUID();
    const claim=await repository.mutate(uid,state=>{
      let item=getItem(state,itemId);
      if(kind==="add") {
        // Recover abandoned ADD placeholders after an expired ingress lease.
        state.items=state.items.filter(i=>!i.pendingAdd||i.itemId===itemId||i.lease?.expiresAt>now);
        if(item&&!item.pendingAdd)return output({existing:item});
        if(item?.lease?.expiresAt>now) return output({busy:true});
        if(!item) {
          if(state.items.length>=MAX_ITEMS)fail("WISHLIST_LIMIT");
          item={itemId,url:candidate.url,store:candidate.store.name,
            enabled:false,size:null,targetPriceMinor:null,highlight:false,
            checkedAt:null,lastAttemptAt:null,lastAttemptSucceeded:false,
            createdAt:now,settingsRevision:0,pendingAdd:true,
            reliablePrice:"off",reliableSize:"off",facts:null,preview,event:null,lease:null};
          state.items.push(item);
        }
      } else {
        if(!item||item.pendingAdd)fail("WISHLIST_NOT_FOUND");
        if(kind==="poll"&&(!item.enabled||item.pollingSuspended))return output({existing:item});
        if(item.lease?.expiresAt>now)return output({busy:true,item});
        const age=item.lastAttemptAt==null?Infinity:now-item.lastAttemptAt;
        if(age<(kind==="poll"?POLL_MS:REFRESH_MS))return output({existing:item});
      }
      if(!consume(state,now)) {
        if(kind==="add"&&item.pendingAdd) state.items=state.items.filter(i=>i.itemId!==itemId);
        return changed({limit:true});
      }
      item.lease={token,expiresAt:now+LEASE_MS,settingsRevision:item.settingsRevision};
      item.lastAttemptAt=now;
      return changed({item});
    });
    if(claim.existing)return {item:publicItem(claim.existing,clock())};
    if(claim.busy) {
      if(claim.item)return {item:publicItem(claim.item,clock()),busy:true};
      fail("ADD_PENDING");
    }
    if(claim.limit)fail("DAILY_LIMIT");
    const start=Date.now(), target=productUrl(claim.item.url);
    const facts=target?await Promise.resolve().then(()=>verify(target)).catch(()=>({ok:false})):{ok:false};
    const finish=await repository.mutate(uid,state=>{
      const current=getItem(state,itemId);
      if(!current||current.lease?.token!==token)return output({item:current&&!current.pendingAdd?current:null});
      if(kind==="add"&&facts?.ambiguous) {
        state.items=state.items.filter(i=>i.itemId!==itemId);
        return changed({ambiguous:true});
      }
      const updated=applyFacts(current,facts,clock(),{
        allowAlert:kind!=="add",
      });
      state.items=state.items.map(i=>i.itemId===itemId?updated:i);
      return changed({item:updated});
    });
    logger?.info?.("WISHLIST_WEB_CHECK",{kind,latencyMs:Date.now()-start,verified:!!facts?.ok});
    if(finish.ambiguous)fail("AMBIGUOUS_VARIANT");
    if(!finish.item)fail("WISHLIST_NOT_FOUND");
    await sendPending(uid,itemId);
    return {item:publicItem(finish.item,clock())};
  }
  return {
    async dispatch(auth,data={}) {
      const uid=auth?.uid;
      if(!uid)fail("UNAUTHENTICATED");
      if(!authorized(uid))fail("PILOT_DISABLED");
      const op=String(data.operation||"").toUpperCase();
      if(op==="LIST") {
        const state=await repository.read(uid);
        const items=state.items.filter(i=>!i.pendingAdd).map(i=>publicItem(i,clock()));
        return {items};
      }
      if(op==="ADD"){
        const candidate=productUrl(data.url);
        if(!candidate)fail("UNSUPPORTED_URL");
        return refresh(uid,canonicalIdentifier(candidate),{kind:"add",candidate,preview:sanitizedPreview(data.preview,candidate)});
      }
      if(!validItemId(data.itemId))fail("INVALID_ITEM");
      const itemId=data.itemId;
      if(op==="REFRESH")return refresh(uid,itemId);
      if(!["REMOVE","UPDATE","ACKNOWLEDGE","ACK"].includes(op))fail("INVALID_OPERATION");
      return repository.mutate(uid,state=>{
        const item=getItem(state,itemId);
        if(!item||item.pendingAdd) {
          if(op==="REMOVE")return output({removed:false});
          fail("WISHLIST_NOT_FOUND");
        }
        if(op==="REMOVE"){
          state.items=state.items.filter(i=>i.itemId!==itemId);return changed({removed:true});
        }
        const updated=op==="UPDATE"?updateSettings(item,data,clock()):{...item,highlight:false};
        state.items=state.items.map(i=>i.itemId===itemId?updated:i);
        return changed({item:publicItem(updated,clock())});
      });
    },
    async poll() {
      if(!authorized(ownerUid)||pollingEnabled!==true)return {status:"disabled",checked:0};
      const state=await repository.read(ownerUid), now=clock();
      const items=state.items.filter(i=>!i.pendingAdd&&i.enabled&&!i.pollingSuspended&&
        (i.lastAttemptAt==null||now-i.lastAttemptAt>=POLL_MS)).sort((a,b)=>(a.lastAttemptAt||0)-(b.lastAttemptAt||0));
      let checked=0;
      // One owner only; hard daily count plus per-item lease, no scan of users.
      for(const item of items.slice(0,MAX_ITEMS)) {
        try{await refresh(ownerUid,item.itemId,{kind:"poll"});checked++;}
        catch(e){if(e.code==="DAILY_LIMIT")break;if(e.code!=="WISHLIST_NOT_FOUND")logger?.warn?.("WISHLIST_WEB_POLL_FAILED");}
      }
      // Recover committed pending events after a crash before claim. No
      // disabled or removed item is ever eligible.
      const current=await repository.read(ownerUid);
      for(const item of current.items.filter(i=>i.enabled&&i.event?.status==="pending")) await sendPending(ownerUid,item.itemId);
      return {status:"complete",checked};
    },
  };
}
function createWishlistWebPush({messaging,tokenStore}) {
  return async(uid,itemId,event)=>{
    const tokens=[...new Set(await tokenStore.getTokens(uid))].filter(Boolean).slice(0,30);
    if(!tokens.length)return "retry";
    const image=event.imageUrl?{imageUrl:event.imageUrl}:{};
    const response=await messaging.sendEachForMulticast({
      tokens,notification:{title:event.title,body:event.body,...image},
      data:{type:"WISHLIST_WEB_V1_ITEM",wishlistItemId:itemId,itemId,eventId:event.eventId},
      android:{priority:"high",notification:{channelId:"wishlist_updates",tag:event.eventId,...image}},
      ...(event.imageUrl?{apns:{payload:{aps:{mutableContent:true}},fcmOptions:{imageUrl:event.imageUrl}}}:{}),
    });
    const invalid=tokens.filter((_,index)=>[
      "messaging/invalid-registration-token","messaging/registration-token-not-registered",
    ].includes(response.responses[index]?.error?.code));
    if(invalid.length)await tokenStore.removeTokens(uid,invalid).catch(()=>{});
    if(response.responses.some(r=>r.success))return "delivered";
    const retryable=new Set(["messaging/server-unavailable","messaging/internal-error","messaging/message-rate-exceeded","messaging/device-message-rate-exceeded","messaging/quota-exceeded","messaging/invalid-registration-token","messaging/registration-token-not-registered"]);
    return response.responses.length===tokens.length&&response.responses.every(r=>retryable.has(r.error?.code))?"retry":"skipped";
  };
}
module.exports={WishlistWebError,MAX_ITEMS,MAX_FETCH_PER_DAY,REFRESH_MS,POLL_MS,FRESH_MS,
  sizeKey,moneyMinor,canonicalIdentifier,exactProductEvidence,verifyWishlistUrl,evaluate,publicItem,
  createFirestoreWishlistWebRepository,createMemoryWishlistWebRepository,createWishlistWebService,createWishlistWebPush};
