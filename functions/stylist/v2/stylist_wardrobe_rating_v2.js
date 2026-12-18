"use strict";

// Empty fields and booleans are not wardrobe ratings. Accept legacy
// decimal numeric strings without inventing a rating for unknown metadata.
function knownWardrobeRatingV2(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const rating = Number(value.trim());
  return Number.isFinite(rating) ? rating : null;
}

module.exports = {knownWardrobeRatingV2};
