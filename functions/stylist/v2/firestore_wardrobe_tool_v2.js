"use strict";

const {approvedCatalogObject} = require("../../home/home_ai_composer_v1");
const {knownWardrobeRatingV2} = require("./stylist_wardrobe_rating_v2");
const {recordFootwearEvidenceV2, copyFootwearEvidenceV2} = require("./stylist_work_footwear_gap_v2");
const {recordCoreCoverageV2,copyCoreCoverageV2}=require("./stylist_core_coverage_v2");

const HIKING_TECHNICAL_TYPES = new Set(["hiking_shoes", "hiking_boots", "trekking_shoes", "trekking_boots"]);
const MAX_WARDROBE_ITEMS = 200;
const wardrobeCacheByUid = new Map();

function text(value, max = 2000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function wardrobeIdV2(value) {
  if (typeof value !== "string" || value.length > 180 || !value.trim() ||
      /[\/\u0000-\u001f]/u.test(value) || /^(?:\.{1,2}|__.*__|null|undefined)$/i.test(value.trim())) return null;
  return value.trim();
}

function strings(value, max = 24) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => text(String(item), 120)).filter(Boolean))].slice(0, max);
}

function safeMap(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function cloneItems(items) {
  const clone = JSON.parse(JSON.stringify(Array.isArray(items) ? items : []));
  return copyCoreCoverageV2(items,copyFootwearEvidenceV2(items, clone));
}

function timestampToken(value) {
  if (value == null) return "";
  if (typeof value.toMillis === "function") return String(value.toMillis());
  if (typeof value.toDate === "function") return String(value.toDate().getTime());
  if (value instanceof Date) return String(value.getTime());
  if (Number.isFinite(Number(value))) return String(Number(value));
  return text(String(value), 120);
}

function approvedStylistImageV2(item, uid, id) {
  // Use the existing read-only object contract. Require that the published
  // Firebase URL resolves to that very object, never a camera or shopping URL.
  const photo = item.catalogPhoto;
  const approved = approvedCatalogObject(item, uid, id);
  if (!approved) return null;
  const url = approved.path === photo.candidateStoragePath ?
    photo.candidateImageUrl : photo.transparentVariant?.imageUrl;
  try {
    const parsed = new URL(url);
    const object = parsed.pathname.match(/^\/v0\/b\/[^/]+\/o\/(.+)$/);
    if (parsed.protocol !== "https:" || parsed.host !== "firebasestorage.googleapis.com" ||
        parsed.username || parsed.password || !object || decodeURIComponent(object[1]) !== approved.path) return null;
    return parsed.href;
  } catch (_) {return null;}
}

function projectWardrobeItemV2(id, raw = {}, uid = null) {
  const item = safeMap(raw);
  const bodySlots = strings(item.bodySlots, 8);
  const canonicalType = text(item.canonicalType || item.type, 100).toLowerCase();
  const isFootwear = bodySlots.includes("feet");
  const category = isFootwear ? "footwear" : text(item.category || item.categoryKey, 100).toLowerCase();
  return {
    id: text(id, 180),
    name: text(item.name || item.typePretty || item.type || canonicalType, 160),
    category,
    stylingVisualEvidence: text(item.visual_description || item.visualDescription || item.description, 380) || null,
    subCategory: text(item.subCategory || item.subCategoryKey, 100),
    mainGroup: text(item.mainGroup || item.mainGroupKey, 100),
    canonicalType,
    canonicalFamily: text(item.canonicalFamily, 100).toLowerCase(),
    bodySlots,
    layerPosition: text(item.layerPosition, 80).toLowerCase(),
    colorProfile: safeMap(item.colorProfile),
    colors: strings(item.colors, 8),
    styles: Array.isArray(item.styles) ? strings(item.styles, 12) : null,
    patterns: Array.isArray(item.patterns) ? strings(item.patterns, 8) : null,
    fit: text(item.fit, 60) || null,
    warmth: knownWardrobeRatingV2(item.warmth),
    formality: knownWardrobeRatingV2(item.formality),
    outfitFunctions: strings(item.outfitFunctions, 16),
    occasionFit: strings(item.occasionFit, 12),
    seasons: strings(item.seasons, 8),
    accessoryGroup: text(item.accessoryGroup, 80).toLowerCase() || null,
    ...(uid ? {catalogEvidenceUrl: approvedStylistImageV2(item, uid, id)} : {
      productImageUrl: text(item.productImageUrl, 2000),
      cutoutImageUrl: text(item.cutoutImageUrl, 2000),
      cleanImageUrl: text(item.cleanImageUrl, 2000),
      imageUrl: text(item.imageUrl || item.originalImageUrl, 2000),
      originalImageUrl: text(item.originalImageUrl, 2000),
      storagePath: text(item.storagePath, 1000),
      cleanStoragePath: text(item.cleanStoragePath, 1000),
      productStoragePath: text(item.productStoragePath, 1000),
      processing: {product: text(safeMap(item.processing).product || item["processing.product"], 40)},
    }),
    safety: {
      // Conservative authority: ordinary/winter boots are NOT promoted to
      // technical hiking footwear merely because the activity is a hike.
      // This does not claim waterproofing, grip, or ice safety.
      hikingTechnical: isFootwear && HIKING_TECHNICAL_TYPES.has(canonicalType),
    },
  };
}

function materializeStylistCardItemV2(item, reason = "") {
  // Flutter reads the approved catalog from the live document by ID. Signed
  // evidence URLs do not belong in job results or saved conversations.
  const {catalogEvidenceUrl, stylingVisualEvidence, ...card} = item;
  return {
    ...card,
    ...(typeof reason === "string" && reason.trim() ?
      {stylistSelectionReason: reason.trim()} : {}),
  };
}

function categoryMatches(item, rawCategory) {
  const category = text(rawCategory, 100).toLowerCase();
  if (!category) return false;
  if (["footwear", "feet", "shoes", "topanky", "topánky"].includes(category)) {
    return item.bodySlots.includes("feet");
  }
  if (["lower_body", "bottom", "bottoms", "nohavice", "rifle", "kraťasy", "kratasy"].includes(category)) {
    return item.bodySlots.includes("lower_body");
  }
  if (["upper_body", "top", "tops", "tricko", "tričko"].includes(category)) {
    return item.bodySlots.includes("upper_body") && !["mid", "outer", "shell"].includes(item.layerPosition);
  }
  if (["layer", "layers", "mikina", "sveter", "bunda", "outerwear"].includes(category)) {
    return item.bodySlots.includes("upper_body") && ["mid", "outer", "shell"].includes(item.layerPosition);
  }
  if (["full_body", "dress"].includes(category)) return item.bodySlots.includes("full_body");
  if (["accessory", "accessories", "doplnok", "doplnky"].includes(category)) {
    return Boolean(item.accessoryGroup) || item.bodySlots.every((slot) =>
      !["upper_body", "lower_body", "full_body", "feet"].includes(slot));
  }
  return item.category === category || item.canonicalFamily === category || item.canonicalType === category;
}

function clearWardrobeCacheV2(uid = null) {
  if (uid == null) wardrobeCacheByUid.clear();
  else wardrobeCacheByUid.delete(String(uid));
}

async function readWardrobeRevisionTokenV2(root) {
  // A count catches add/remove. The newest updatedAt catches ordinary item
  // edits. If either capability is unavailable, return null and deliberately
  // bypass the cache instead of risking a stale wardrobe recommendation.
  if (!root || typeof root.count !== "function" || typeof root.orderBy !== "function") return null;
  try {
    const [countSnapshot, latestSnapshot] = await Promise.all([
      root.count().get(),
      root.orderBy("updatedAt", "desc").limit(1).get(),
    ]);
    const count = Number(countSnapshot?.data?.()?.count);
    if (!Number.isFinite(count) || count < 0) return null;
    if (count === 0) return "0:empty";
    const latestDoc = latestSnapshot?.docs?.[0];
    if (!latestDoc?.exists && !latestDoc?.id) return null;
    const latest = latestDoc.data?.() || {};
    const updated = timestampToken(latest.updatedAt);
    if (!updated) return null;
    const itemRevision = Number.isFinite(Number(latest.wardrobeItemRevision)) ? Number(latest.wardrobeItemRevision) : 0;
    return `${count}:${updated}:${text(latestDoc.id, 180)}:${itemRevision}`;
  } catch (_) {
    return null;
  }
}

async function loadRevisionAwareWardrobeV2({cacheKey, loadRevision, loadItems}) {
  const key = String(cacheKey || "");
  const revision = await loadRevision();
  if (revision != null && key) {
    const cached = wardrobeCacheByUid.get(key);
    if (cached?.revision === revision && Array.isArray(cached.items)) return cloneItems(cached.items);
  }
  const items = await loadItems(revision);
  if (revision != null && key) {
    wardrobeCacheByUid.set(key, {
      revision,
      items: cloneItems(items),
      byId: new Map(items.map((item) => [item.id, cloneItems([item])[0]])),
    });
  } else if (key) {
    wardrobeCacheByUid.delete(key);
  }
  return cloneItems(items);
}

async function readCachedWardrobeSubsetIfFreshV2({cacheKey, ids, loadRevision}) {
  const key = String(cacheKey || "");
  const unique = [...new Set((ids || []).map((id) => text(id, 180)).filter(Boolean))];
  const cached = key ? wardrobeCacheByUid.get(key) : null;
  if (!cached?.byId || !(cached.byId instanceof Map) || !unique.every((id) => cached.byId.has(id))) return null;
  const revision = await loadRevision();
  if (revision == null || revision !== cached.revision) {
    if (key) wardrobeCacheByUid.delete(key);
    return null;
  }
  return unique.map((id) => cloneItems([cached.byId.get(id)])[0]);
}

function createFirestoreWardrobeToolV2({db, uid}) {
  if (!db || !uid) throw new TypeError("wardrobe_v2_firestore_dependencies_required");
  const root = db.collection("users").doc(uid).collection("wardrobe");
  const cacheKey = String(uid);

  async function loadExact(ids) {
    const unique = [...new Set((ids || []).map(wardrobeIdV2).filter(Boolean))].slice(0, 20);
    if (!unique.length) return [];
    const cached = await readCachedWardrobeSubsetIfFreshV2({
      cacheKey,
      ids: unique,
      loadRevision: () => readWardrobeRevisionTokenV2(root),
    });
    if (cached != null) return cached;
    const snapshots = typeof db.getAll === "function" ?
      await db.getAll(...unique.map((id) => root.doc(id))) :
      await Promise.all(unique.map((id) => root.doc(id).get()));
    return snapshots.filter((snapshot) => snapshot.exists)
      .map((snapshot) => projectWardrobeItemV2(snapshot.id, snapshot.data() || {}, uid));
  }

  async function readAllFromFirestore(revision) {
    const snapshot = await root.limit(MAX_WARDROBE_ITEMS).get();
    const docs = snapshot.docs.filter((doc) => wardrobeIdV2(doc.id) === doc.id);
    const rows = docs.map((doc) => doc.data() || {});
    const items = rows.map((row, i) => projectWardrobeItemV2(docs[i].id, row, uid));
    // Reuse the existing count probe. An unknown count, cap hit, filtered
    // document or mismatch cannot establish the absence of an alternative.
    if (docs.length === snapshot.docs.length && docs.length < MAX_WARDROBE_ITEMS &&
        revision?.startsWith(docs.length + ":")) {recordFootwearEvidenceV2(items, rows); recordCoreCoverageV2(items,rows);}
    return items;
  }

  async function loadAll() {
    return loadRevisionAwareWardrobeV2({
      cacheKey,
      loadRevision: () => readWardrobeRevisionTokenV2(root),
      loadItems: readAllFromFirestore,
    });
  }

  async function loadCategory(itemIds, category, types) {
    const slot = new Map([["footwear", "feet"], ["layer", "upper_body"], ["lower_body", "lower_body"],
      ["upper_body", "upper_body"], ["full_body", "full_body"]]).get(category);
    const typeFilter = strings(types, 12);
    const matches = (item) => (!typeFilter.length || typeFilter.includes(item.canonicalType)) &&
      categoryMatches(item, category);
    const cached = wardrobeCacheByUid.get(cacheKey);
    // A truncated full read is never a complete category index.
    if (cached?.items?.length < MAX_WARDROBE_ITEMS && itemIds.every((id) => cached.byId.has(id))) {
      const revision = await readWardrobeRevisionTokenV2(root);
      if (revision != null && revision === cached.revision) {
        return cloneItems(cached.items.filter((item) => itemIds.includes(item.id) || matches(item)));
      }
      wardrobeCacheByUid.delete(cacheKey);
    }
    if (!slot || typeof root.where !== "function") {
      return (await loadAll()).filter((item) => itemIds.includes(item.id) || matches(item));
    }
    const query = typeFilter.length ? root.where("canonicalType", "in", typeFilter) :
      root.where("bodySlots", "array-contains", slot);
    const [current, snapshot] = await Promise.all([loadExact(itemIds), query.limit(MAX_WARDROBE_ITEMS).get()]);
    const items = new Map(current.map((item) => [item.id, item]));
    for (const doc of snapshot.docs) {
      if (items.has(doc.id) || wardrobeIdV2(doc.id) !== doc.id) continue;
      const item = projectWardrobeItemV2(doc.id, doc.data() || {}, uid);
      if (matches(item)) items.set(item.id, item);
    }
    return [...items.values()];
  }

  return Object.freeze({
    async retrieve({scope, itemIds = [], category = null, types = []}) {
      if (scope === "none") return [];
      if (scope === "current_outfit") return loadExact(itemIds);
      if (scope === "current_outfit_plus_category") {
        return loadCategory(itemIds, category, types);
      }
      if (scope === "category") {
        return loadCategory([], category, types);
      }
      if (scope === "full_relevant") return loadAll();
      throw new TypeError(`unsupported_wardrobe_scope:${scope}`);
    },

    async materialize(ids, reasonsById = {}) {
      return (await loadExact(ids)).map((item) =>
        materializeStylistCardItemV2(item, reasonsById[item.id]));
    },
  });
}

module.exports = {
  wardrobeIdV2,
  HIKING_TECHNICAL_TYPES,
  categoryMatches,
  clearWardrobeCacheV2,
  createFirestoreWardrobeToolV2,
  loadRevisionAwareWardrobeV2,
  materializeStylistCardItemV2,
  projectWardrobeItemV2,
  readCachedWardrobeSubsetIfFreshV2,
  readWardrobeRevisionTokenV2,
};
