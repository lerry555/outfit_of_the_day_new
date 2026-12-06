/// Image URL priority helper used across the app.
///
/// Default (legacy) display order:
/// product (only when `processing.product == done` and distinct from original)
/// → cutout → clean → imageUrl / originalImageUrl.
///
/// Owned-V2 (`storagePath` under `wardrobe/{uid}/...`) keeps that order but
/// only accepts product/cutout/clean URLs proven to be the owned original or a
/// rembg/studio derivative of it. Remote seed / Serper `productImageUrl` cannot
/// replace the classified garment. `originalImageUrl` is lineage-only while
/// the owned `imageUrl` exists.
library wardrobe_image_url_priority;

import 'package:flutter/foundation.dart';

import '../Services/product_link_v2_display_policy.dart';
import 'home_debug_logging.dart';

bool _isHttpUrl(String? s) {
  final u = (s ?? '').trim();
  return u.startsWith('http://') || u.startsWith('https://');
}

bool _urlsEqual(String? a, String? b) {
  if (a == null || b == null) return false;
  return a.trim() == b.trim();
}

String _processingStatus(Map<String, dynamic> item, String key) {
  final p = item['processing'];
  if (p is Map) {
    final v = (p.cast<String, dynamic>()[key] ?? '').toString().trim();
    if (v.isNotEmpty) return v;
  }
  final dotted = item['processing.$key'];
  if (dotted != null) {
    final v = dotted.toString().trim();
    if (v.isNotEmpty) return v;
  }
  return '';
}

String? _getStr(Map<String, dynamic> item, String key) {
  final v = item[key];
  if (v == null) return null;
  final s = v.toString().trim();
  return s.isEmpty ? null : s;
}

bool _isOwnedV2Item(Map<String, dynamic> item) {
  return isOwnedV2CanonicalStoragePath(_getStr(item, 'storagePath'));
}

bool _allowOwnedV2DisplayUrl(Map<String, dynamic> item, String? url) {
  if (!_isHttpUrl(url)) return false;
  if (!_isOwnedV2Item(item)) return true;
  return isOwnedV2SameSourceDisplayUrl(item: item, url: url);
}

String? _pathOwner(String? path) {
  final parts = (path ?? '').trim().split('/');
  return parts.length >= 3 && parts.first == 'wardrobe' && parts[1].isNotEmpty
      ? parts[1]
      : null;
}

String? _itemId(Map<String, dynamic> item) =>
    _getStr(item, '__id') ?? _getStr(item, 'id') ?? _getStr(item, 'documentId');

/// Accept only the exact backend-owned APPROVED contract.  Queue candidates,
/// canaries and rejected outputs never write this document shape and therefore
/// cannot become a display image merely by carrying a URL.
bool canUseApprovedCatalogPhoto(Map<String, dynamic> item) {
  final raw = item['catalogPhoto'];
  if (raw is! Map) return false;
  final photo = raw.cast<String, dynamic>();
  if (photo['state'] != 'APPROVED' || photo['displayEligible'] != true) {
    return false;
  }
  final validation = photo['validation'];
  if (validation is! Map ||
      validation['practicalRecognizabilityVerdict'] != 'ACCEPT' ||
      validation['catalogQualityVerdict'] != 'PASS' ||
      validation['overallVerdict'] != 'PASS') {
    return false;
  }
  final sourcePath = _getStr(item, 'storagePath');
  final sourceOwner = _pathOwner(sourcePath);
  final itemId = _itemId(item);
  final candidatePath = (photo['candidateStoragePath'] ?? '').toString().trim();
  final url = (photo['candidateImageUrl'] ?? '').toString().trim();
  if (sourcePath == null ||
      sourceOwner == null ||
      itemId == null ||
      !_isHttpUrl(url)) {
    return false;
  }
  if (photo['sourceOwnerId']?.toString().trim() != sourceOwner ||
      photo['sourceStoragePath']?.toString().trim() != sourcePath ||
      !RegExp(
        r'^[a-f0-9]{64}$',
      ).hasMatch((photo['sourceSha256'] ?? '').toString()) ||
      !RegExp(
        r'^[a-f0-9]{64}$',
      ).hasMatch((photo['candidateSha256'] ?? '').toString())) {
    return false;
  }
  return candidatePath.startsWith(
    'wardrobe_ai_candidates/$sourceOwner/$itemId/',
  );
}

String? approvedCatalogPhotoUrl(Map<String, dynamic> item) {
  if (!canUseApprovedCatalogPhoto(item)) return null;
  return _getStr(
    (item['catalogPhoto'] as Map).cast<String, dynamic>(),
    'candidateImageUrl',
  );
}

bool canUseProductImageUrl(Map<String, dynamic> item) {
  final product = _getStr(item, 'productImageUrl');
  if (!_isHttpUrl(product)) return false;

  final productStatus = _processingStatus(item, 'product');
  if (productStatus != 'done') return false;

  final legacy = _getStr(item, 'imageUrl');
  final original = _getStr(item, 'originalImageUrl');
  if (_urlsEqual(product, legacy) || _urlsEqual(product, original)) {
    return false;
  }

  if (_isOwnedV2Item(item)) {
    return isOwnedV2SameSourceDisplayUrl(item: item, url: product);
  }

  return true;
}

/// Result of wardrobe image URL selection (shared by cards and detail).
class WardrobeImagePick {
  final String? url;
  final String reason;

  const WardrobeImagePick({required this.url, required this.reason});
}

/// A display choice for the spatial Wardrobe Cover Flow.
///
/// Cover Flow is intentionally different from the ordinary catalog card: when
/// a trusted, same-source cutout exists it is the only asset that can actually
/// float over the dark scene.  A catalog JPEG is still a valid fallback, but
/// this class makes that distinction explicit instead of pretending that an
/// opaque image has had its background removed in the UI.
class WardrobeCoverFlowImagePick extends WardrobeImagePick {
  final bool isTransparentCutout;

  /// True when an APPROVED catalog image is available, but the document does
  /// not contain a separately alpha-verified catalog/cutout derivative. This
  /// is diagnostic state only; Cover Flow must never invent transparency.
  final bool needsTransparentCatalogVariant;

  const WardrobeCoverFlowImagePick({
    required super.url,
    required super.reason,
    required this.isTransparentCutout,
    this.needsTransparentCatalogVariant = false,
  });
}

bool _isExplicitlyAlphaVerified(dynamic value) {
  if (value is bool) return value;
  if (value is! Map) return false;
  final map = value.cast<String, dynamic>();
  return map['alphaVerified'] == true || map['hasAlpha'] == true;
}

/// A PNG filename alone is not proof of alpha pixels. The client only enables
/// mesh deformation after the image pipeline has persisted an explicit alpha
/// verification marker. Older cutouts remain valid display fallbacks but are
/// treated as opaque until that fact is known.
bool _hasVerifiedCutoutAlpha(Map<String, dynamic> item) {
  if (_isExplicitlyAlphaVerified(item['cutoutAlphaVerified']) ||
      _isExplicitlyAlphaVerified(item['cutoutHasAlpha'])) {
    return true;
  }
  final variants = item['imageVariants'];
  if (variants is Map) {
    return _isExplicitlyAlphaVerified(
      variants.cast<String, dynamic>()['cutout'],
    );
  }
  return false;
}

Map<String, dynamic>? _approvedTransparentCatalogVariant(
  Map<String, dynamic> item,
) {
  if (!canUseApprovedCatalogPhoto(item)) return null;
  final catalog = (item['catalogPhoto'] as Map).cast<String, dynamic>();
  final variant = catalog['transparentVariant'];
  if (variant is! Map) return null;
  final value = variant.cast<String, dynamic>();
  final owner = _pathOwner(_getStr(item, 'storagePath'));
  final itemId = _itemId(item);
  if (owner == null ||
      itemId == null ||
      value['schemaVersion'] != 'catalog-photo-transparent-variant-v1' ||
      value['state'] != 'APPROVED' ||
      value['displayEligible'] != true ||
      value['alphaVerified'] != true ||
      !_isExplicitlyAlphaVerified(value['alphaVerified']) ||
      value['ownerId']?.toString().trim() != owner ||
      value['itemId']?.toString().trim() != itemId ||
      value['parentCandidateStoragePath']?.toString().trim() !=
          catalog['candidateStoragePath']?.toString().trim() ||
      value['parentCandidateSha256']?.toString().trim() !=
          catalog['candidateSha256']?.toString().trim() ||
      value['parentSourceStoragePath']?.toString().trim() !=
          catalog['sourceStoragePath']?.toString().trim() ||
      value['parentSourceSha256']?.toString().trim() !=
          catalog['sourceSha256']?.toString().trim() ||
      !RegExp(
        r'^[a-f0-9]{64}$',
      ).hasMatch(value['sha256']?.toString().trim() ?? '') ||
      (value['generation']?.toString().trim() ?? '').isEmpty ||
      !_isHttpUrl(value['imageUrl']?.toString()) ||
      !(value['storagePath']?.toString().trim() ?? '').startsWith(
        'wardrobe_ai_candidates/$owner/$itemId/transparent/',
      )) {
    return null;
  }
  final alphaValidation = value['alphaValidation'];
  if (alphaValidation is! Map ||
      alphaValidation['alphaChannelVerdict'] != 'PASS' ||
      (alphaValidation['transparentPixelCount'] as num? ?? 0) <= 0) {
    return null;
  }
  final catalogCandidateGeneration =
      catalog['candidateGeneration']?.toString().trim() ?? '';
  if (catalogCandidateGeneration.isNotEmpty &&
      value['parentCandidateGeneration']?.toString().trim() !=
          catalogCandidateGeneration) {
    return null;
  }
  final catalogSourceGeneration =
      catalog['sourceGeneration']?.toString().trim() ?? '';
  if (catalogSourceGeneration.isNotEmpty &&
      value['parentSourceGeneration']?.toString().trim() !=
          catalogSourceGeneration) {
    return null;
  }
  return value;
}

/// Chooses the safest image for the spatial Cover Flow.
///
/// A `cutoutImageUrl` is accepted only through the same source lineage checks
/// used elsewhere in the app. Cleaned images are deliberately *not* marked as
/// transparent here: a clean image may still be an opaque catalog canvas.
/// The cutout asset remains authoritative about alpha; callers must not draw a
/// fake background-removal effect for an opaque fallback.
WardrobeCoverFlowImagePick pickWardrobeCoverFlowImageUrl(
  Map<String, dynamic> item,
) {
  final catalog = approvedCatalogPhotoUrl(item);
  final cutout = _getStr(item, 'cutoutImageUrl');
  final verifiedCutout =
      _allowOwnedV2DisplayUrl(item, cutout) && _hasVerifiedCutoutAlpha(item);

  if (catalog != null && isVerifiedCatalogCutout(item)) {
    return WardrobeCoverFlowImagePick(
      url: catalog,
      reason: 'catalog_transparent_approved',
      isTransparentCutout: true,
    );
  }
  // An APPROVED catalog candidate is the identity-validated asset. A generic
  // rembg derivative is useful for Home composition, but cannot silently
  // replace it in the Wardrobe just because it has an alpha channel.
  if (catalog != null) {
    final transparentVariant = _approvedTransparentCatalogVariant(item);
    if (transparentVariant != null) {
      return WardrobeCoverFlowImagePick(
        url: transparentVariant['imageUrl']?.toString(),
        reason: 'catalog_transparent_approved',
        isTransparentCutout: true,
      );
    }
    return WardrobeCoverFlowImagePick(
      url: catalog,
      reason: 'catalog_approved_opaque',
      isTransparentCutout: false,
      needsTransparentCatalogVariant: !verifiedCutout,
    );
  }

  if (verifiedCutout) {
    return WardrobeCoverFlowImagePick(
      url: cutout,
      reason: 'cutout_alpha_verified',
      isTransparentCutout: true,
    );
  }

  final fallback = pickBestWardrobeImageUrl(item);
  return WardrobeCoverFlowImagePick(
    url: fallback.url,
    reason: fallback.reason,
    isTransparentCutout: false,
  );
}

WardrobeImagePick pickBestWardrobeImageUrl(Map<String, dynamic> item) {
  final catalog = approvedCatalogPhotoUrl(item);
  if (catalog != null) {
    return WardrobeImagePick(url: catalog, reason: 'catalog_approved');
  }
  if (canUseProductImageUrl(item)) {
    return WardrobeImagePick(
      url: _getStr(item, 'productImageUrl'),
      reason: 'product_done',
    );
  }

  final productStatus = _processingStatus(item, 'product');
  final product = _getStr(item, 'productImageUrl');
  if (_isHttpUrl(product)) {
    if (productStatus != 'done') {
      // product queued/running — fall through to cutout/clean.
    } else if (_urlsEqual(product, _getStr(item, 'imageUrl')) ||
        _urlsEqual(product, _getStr(item, 'originalImageUrl'))) {
      // product same as original — fall through.
    }
  }

  final cutout = _getStr(item, 'cutoutImageUrl');
  if (_allowOwnedV2DisplayUrl(item, cutout)) {
    return WardrobeImagePick(url: cutout, reason: 'cutout');
  }

  final clean = _getStr(item, 'cleanImageUrl');
  if (_allowOwnedV2DisplayUrl(item, clean)) {
    return WardrobeImagePick(url: clean, reason: 'clean');
  }

  final legacy = _getStr(item, 'imageUrl');
  if (_isHttpUrl(legacy)) {
    return WardrobeImagePick(url: legacy, reason: 'imageUrl');
  }

  final original = _getStr(item, 'originalImageUrl');
  if (_isHttpUrl(original)) {
    return WardrobeImagePick(url: original, reason: 'originalImageUrl');
  }

  return const WardrobeImagePick(url: null, reason: 'none');
}

final Set<String> _wardrobeCardImageLogKeys = <String>{};
bool _wardrobeCardImageLoggingEnabled = false;

/// Wardrobe tab only — avoids logging every card while Home is visible (IndexedStack).
void setWardrobeCardImageLoggingEnabled(bool enabled) {
  _wardrobeCardImageLoggingEnabled = enabled;
}

/// Debug: log once per item+pick (cards). Same pick as detail screen.
void debugLogWardrobeCardImage(Map<String, dynamic> item) {
  if (!kDebugMode || !kVerboseHomeLogs || !_wardrobeCardImageLoggingEnabled) {
    return;
  }

  final pick = pickBestWardrobeImageUrl(item);
  final id = (_getStr(item, '__id') ?? _getStr(item, 'id') ?? '').trim();
  final name = (_getStr(item, 'name') ?? 'unknown').trim();
  final logKey = '$id|${pick.url}|${pick.reason}';
  if (_wardrobeCardImageLogKeys.contains(logKey)) return;
  _wardrobeCardImageLogKeys.add(logKey);

  debugPrint(
    '[WARDROBE_CARD_IMAGE] '
    'name=$name '
    'imageUrl=${_getStr(item, 'imageUrl') ?? ''} '
    'cleanImageUrl=${_getStr(item, 'cleanImageUrl') ?? ''} '
    'cutoutImageUrl=${_getStr(item, 'cutoutImageUrl') ?? ''} '
    'productImageUrl=${_getStr(item, 'productImageUrl') ?? ''} '
    'processing.product=${_processingStatus(item, 'product')} '
    'chosenUrl=${pick.url ?? ''} '
    'chosenReason=${pick.reason}',
  );
}

/// Best wardrobe item image for UI (tiles, hero cards, pickers, detail).
String getBestWardrobeImageUrl(Map<String, dynamic> item) {
  return getBestWardrobeImageUrlOrNull(item) ?? '';
}

/// Nullable variant for callers that expect `String?`.
String? getBestWardrobeImageUrlOrNull(Map<String, dynamic> item) {
  return pickBestWardrobeImageUrl(item).url;
}

/// Home outfit canvas — transparent cutout PNGs on dark background (not product-card wells).
///
/// Priority: cutout → product (only if done & distinct) → clean → imageUrl / originalImageUrl.
String? getHomeOutfitImageUrlOrNull(Map<String, dynamic> item) {
  return pickHomeOutfitImageUrl(item).url;
}

bool isVerifiedCatalogCutout(Map<String, dynamic> item) {
  final photo = item['catalogPhoto'];
  return canUseApprovedCatalogPhoto(item) &&
      photo is Map &&
      photo['cutoutVersion'] == 'contrast-v2' &&
      RegExp(
        r'^[a-f0-9]{64}$',
      ).hasMatch((photo['catalogInputSha256'] ?? '').toString()) &&
      (photo['candidateStoragePath'] ?? '').toString().endsWith('.png');
}

/// Visible outfit images must use this strict resolver, never saved snapshot URLs.
String? approvedOutfitCatalogImageUrl(Map<String, dynamic> item) {
  if (isVerifiedCatalogCutout(item)) return approvedCatalogPhotoUrl(item);
  return _approvedTransparentCatalogVariant(item)?['imageUrl']?.toString();
}

WardrobeImagePick pickHomeOutfitImageUrl(Map<String, dynamic> item) {
  final approved = approvedOutfitCatalogImageUrl(item);
  if (approved != null) {
    return WardrobeImagePick(
      url: approved,
      reason: 'catalog_transparent_approved',
    );
  }
  if (item['catalogUploadMode'] == 'confirmed-catalog-v2') {
    return const WardrobeImagePick(url: null, reason: 'catalog_not_ready');
  }
  final cutout = _getStr(item, 'cutoutImageUrl');
  if (_allowOwnedV2DisplayUrl(item, cutout)) {
    return WardrobeImagePick(url: cutout, reason: 'cutout');
  }

  if (canUseProductImageUrl(item)) {
    return WardrobeImagePick(
      url: _getStr(item, 'productImageUrl'),
      reason: 'product_done',
    );
  }

  final clean = _getStr(item, 'cleanImageUrl');
  if (_allowOwnedV2DisplayUrl(item, clean)) {
    return WardrobeImagePick(url: clean, reason: 'clean');
  }

  final legacy = _getStr(item, 'imageUrl');
  if (_isHttpUrl(legacy)) {
    return WardrobeImagePick(url: legacy, reason: 'imageUrl');
  }

  final original = _getStr(item, 'originalImageUrl');
  if (_isHttpUrl(original)) {
    return WardrobeImagePick(url: original, reason: 'originalImageUrl');
  }

  return const WardrobeImagePick(url: null, reason: 'none');
}

/// @deprecated Use [getBestWardrobeImageUrlOrNull].
String? resolveWardrobeImageUrl(Map<String, dynamic> item) {
  return getBestWardrobeImageUrlOrNull(item);
}

/// Home hero outfit tiles — prefer transparent cutout over product-card URLs.
String? resolveHeroHomeOutfitImageUrl(Map<String, dynamic> item) {
  return getHomeOutfitImageUrlOrNull(item);
}

/// All candidate URLs in display priority (for image load fallbacks).
List<String> wardrobeImageUrlCandidates(Map<String, dynamic> item) {
  final out = <String>[];
  void add(String? u) {
    if (u == null || !_isHttpUrl(u) || out.contains(u)) return;
    out.add(u);
  }

  add(approvedCatalogPhotoUrl(item));
  if (canUseProductImageUrl(item)) {
    add(_getStr(item, 'productImageUrl'));
  }
  final cutout = _getStr(item, 'cutoutImageUrl');
  if (_allowOwnedV2DisplayUrl(item, cutout)) add(cutout);
  final clean = _getStr(item, 'cleanImageUrl');
  if (_allowOwnedV2DisplayUrl(item, clean)) add(clean);
  add(_getStr(item, 'imageUrl'));
  add(_getStr(item, 'originalImageUrl'));
  if (!_isOwnedV2Item(item)) {
    add(_getStr(item, 'productLinkSeedImageUrl'));
  }
  return out;
}
