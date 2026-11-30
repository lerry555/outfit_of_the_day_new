"use strict";

const SHA256 = /^[a-f0-9]{64}$/;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function approvedCatalogPhoto(item) {
  const photo = item?.catalogPhoto;
  const validation = photo?.validation;
  if (!photo || typeof photo !== "object" ||
      photo.state !== "APPROVED" || photo.displayEligible !== true ||
      validation?.practicalRecognizabilityVerdict !== "ACCEPT" ||
      validation?.catalogQualityVerdict !== "PASS" ||
      validation?.overallVerdict !== "PASS") return null;
  return photo;
}

/// Validates the storage-only transparent derivative of an APPROVED catalog
/// candidate. This intentionally never treats legacy cutoutImageUrl as a
/// transparent catalog substitute.
function approvedTransparentCatalogVariant({item, uid, itemId}) {
  const photo = approvedCatalogPhoto(item);
  const variant = photo?.transparentVariant;
  if (!photo || !variant || typeof variant !== "object") return null;
  const owner = text(photo.sourceOwnerId);
  // Existing Storage rules already grant the owner read access to this exact
  // candidate namespace. A dedicated transparent child prevents a rules
  // expansion while keeping the derivative owner/item scoped.
  const expectedPrefix = `wardrobe_ai_candidates/${owner}/${itemId}/transparent/`;
  const parentGeneration = text(photo.candidateGeneration);
  const sourceGeneration = text(photo.sourceGeneration);
  const alphaValidation = variant.alphaValidation;
  if (variant.schemaVersion !== "catalog-photo-transparent-variant-v1" ||
      variant.state !== "APPROVED" || variant.displayEligible !== true ||
      variant.alphaVerified !== true ||
      alphaValidation?.alphaChannelVerdict !== "PASS" ||
      Number(alphaValidation?.transparentPixelCount || 0) <= 0 ||
      text(variant.ownerId) !== owner || owner !== uid ||
      text(variant.itemId) !== itemId ||
      text(variant.parentCandidateStoragePath) !== text(photo.candidateStoragePath) ||
      text(variant.parentCandidateSha256) !== text(photo.candidateSha256) ||
      text(variant.parentSourceStoragePath) !== text(photo.sourceStoragePath) ||
      text(variant.parentSourceSha256) !== text(photo.sourceSha256) ||
      !SHA256.test(text(variant.sha256)) ||
      !text(variant.generation) || !text(variant.storagePath).startsWith(expectedPrefix) ||
      !/^https:\/\//.test(text(variant.imageUrl))) return null;
  if (parentGeneration && text(variant.parentCandidateGeneration) !== parentGeneration) return null;
  if (sourceGeneration && text(variant.parentSourceGeneration) !== sourceGeneration) return null;
  return variant;
}

module.exports = {approvedCatalogPhoto, approvedTransparentCatalogVariant};
