"use strict";

// Keep the optional AI observation bounded for storage and Home input, with
// no limit on its sentence count. This checks shape, not visual truth.
function normalizeVisualStylingDescription(raw) {
  if (typeof raw !== "string") return undefined;
  const text = raw.replace(/\s+/gu, " ").trim();
  if (!text || [...text].length > 800 || /https?:\/\/|www\.|[<>\p{Cc}\p{Cf}]/iu.test(text)) {
    return undefined;
  }
  return text;
}

module.exports = {normalizeVisualStylingDescription};
