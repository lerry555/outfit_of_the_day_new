"use strict";

function finiteCelsius(raw) {
  if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) return null;
  const number = Number(String(raw).replace("−", "-").replace(",", "."));
  return Number.isFinite(number) ? number : null;
}

function formatTemperatureRangeSkV2(minimum, maximum, representative = null) {
  const low = finiteCelsius(minimum);
  const high = finiteCelsius(maximum);
  if (low != null && high != null && low <= high) {
    const min = Math.round(low);
    const max = Math.round(high);
    return min === max ? `${min} °C` : `${min} až ${max} °C`;
  }
  const point = finiteCelsius(representative);
  return point == null ? null : `${Math.round(point)} °C`;
}

// Only collapse a printed Celsius interval whose two endpoints are equal.
// Do not modify real intervals, forecast times, prices or any source facts.
function collapseDuplicateTemperatureRangesSkV2(text) {
  return String(text || "").replace(
    /(?<![\d.,+\-−])([+\-−]?\d+(?:[.,]\d+)?)\s*(?:°\s*C\s*)?(?:\baž\s+|[–—-]\s*)([+\-−]?\d+(?:[.,]\d+)?)\s*°\s*C\b/giu,
    (span, a, b) => {
      const first = finiteCelsius(a);
      const second = finiteCelsius(b);
      return first != null && first === second ? `${first === 0 ? 0 : a.replace(".", ",")} °C` : span;
    },
  );
}

module.exports = {formatTemperatureRangeSkV2, collapseDuplicateTemperatureRangesSkV2};
