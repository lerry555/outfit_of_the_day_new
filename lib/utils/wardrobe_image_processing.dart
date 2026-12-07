import 'package:flutter/material.dart';

import '../Services/product_link_image_cleanup.dart';
import '../widgets/wardrobe_processing_spinner.dart';
import 'wardrobe_image_url_priority.dart';

/// Decode budget for wardrobe grid/preview tiles (~3-across on a phone).
const int kWardrobeTileImageCacheWidth = 256;

/// Decode budget for Home hero tiles. Bounded; never full camera resolution.
const int kHomeHeroImageCacheWidth = 720;

/// Decode budget for the clothing-detail hero (bounded, not full camera resolution).
const int kWardrobeDetailImageCacheWidth = 720;

/// Visible preview tiles per category row. Only three tiles are on screen;
/// decoding extra network images on the UI thread caused wardrobe ANRs.
const int kWardrobeCategoryPreviewTileCount = 3;

/// Single light well — matches typical clean/cutout PNG canvas (pure white).
const Color wardrobeItemImageBackground = Color(0xFFFFFFFF);

/// Tiles: no inset so [BoxFit.contain] fills the card.
const EdgeInsets wardrobeTileImagePadding = EdgeInsets.zero;

/// Detail hero: same well, no extra inner box.
const EdgeInsets wardrobeDetailImagePadding = EdgeInsets.zero;

enum WardrobeImageProcessingState { idle, processing, ready, failed }

bool wardrobeItemShowsImageProcessingBadge(Map<String, dynamic> raw) =>
    wardrobeItemImageProcessingState(raw) ==
    WardrobeImageProcessingState.processing;

/// Same priority as [ClothingDetailScreen] / [getBestWardrobeImageUrl].
String wardrobeTileDisplayImageUrl(Map<String, dynamic> data) {
  return getBestWardrobeImageUrl(data);
}

/// Whether a confirmed catalogue upload ended without an approved photo.
bool wardrobeItemCatalogPhotoFailed(Map<String, dynamic> data) =>
    data['catalogUploadMode'] == 'confirmed-catalog-v2' &&
    wardrobeItemImageProcessingState(data) ==
        WardrobeImageProcessingState.failed;

/// True while this item still has active image processing.
bool wardrobeItemHasActiveProcessing(Map<String, dynamic> data) =>
    wardrobeItemShowsImageProcessingBadge(data);

/// One status for tiles, carousel and other indicators. A validated cutout
/// outranks stale flags left behind by either generation of the pipeline.
WardrobeImageProcessingState wardrobeItemImageProcessingState(
  Map<String, dynamic> data,
) {
  if (approvedOutfitCatalogImageUrl(data) != null) {
    return WardrobeImageProcessingState.ready;
  }
  String statusFromProcessing(String key) {
    final p = data['processing'];
    if (p is Map) {
      final m = p.cast<String, dynamic>();
      final v = (m[key] ?? '').toString().trim();
      if (v.isNotEmpty) return v;
    }
    final dotted = data['processing.$key'];
    if (dotted != null) {
      final v = dotted.toString().trim();
      if (v.isNotEmpty) return v;
    }
    return '';
  }

  bool hasUrl(String key) => (data[key] ?? '').toString().trim().isNotEmpty;
  bool isActive(String status) => status == 'queued' || status == 'running';

  if (data['catalogUploadMode'] == 'confirmed-catalog-v2') {
    final catalogStatus = statusFromProcessing('catalogAi');
    if (isActive(catalogStatus)) return WardrobeImageProcessingState.processing;
    if (catalogStatus == 'error') return WardrobeImageProcessingState.failed;
    // Confirmed uploads never borrow an old rembg or link-cleanup flag.
    return WardrobeImageProcessingState.idle;
  }
  final cutoutStatus = statusFromProcessing('cutout');
  final productStatus = statusFromProcessing('product');

  final hasCutoutOrClean = hasUrl('cleanImageUrl') || hasUrl('cutoutImageUrl');
  if ((!hasCutoutOrClean && isActive(cutoutStatus)) ||
      (hasCutoutOrClean &&
          !hasUrl('productImageUrl') &&
          isActive(productStatus))) {
    return WardrobeImageProcessingState.processing;
  }
  if (canUseProductImageUrl(data)) return WardrobeImageProcessingState.ready;
  if (cutoutStatus == 'error' || productStatus == 'error') {
    return WardrobeImageProcessingState.failed;
  }
  return data['imageProcessingStatus'] == kImageProcessingStatusProcessing
      ? WardrobeImageProcessingState.processing
      : WardrobeImageProcessingState.idle;
}

String? wardrobeTileImageFallbackUrl(
  Map<String, dynamic> data,
  String failedUrl,
) {
  final failed = failedUrl.trim();
  for (final u in wardrobeImageUrlCandidates(data)) {
    if (u != failed) return u;
  }
  return null;
}

Widget _networkImage({
  required String url,
  required Map<String, dynamic> data,
  required bool showSpinner,
  required BoxFit fit,
  int? cacheWidth,
  int? cacheHeight,
}) {
  return Image.network(
    url,
    fit: fit,
    width: double.infinity,
    height: double.infinity,
    alignment: Alignment.center,
    gaplessPlayback: true,
    cacheWidth: cacheWidth,
    cacheHeight: cacheHeight,
    errorBuilder: (context, error, stackTrace) {
      if (showSpinner) {
        return const Center(
          child: WardrobeProcessingSpinner(size: 28, strokeWidth: 2),
        );
      }
      final fallback = wardrobeTileImageFallbackUrl(data, url);
      if (fallback == null) {
        return const SizedBox.expand();
      }
      return Image.network(
        fallback,
        fit: fit,
        width: double.infinity,
        height: double.infinity,
        alignment: Alignment.center,
        gaplessPlayback: true,
        cacheWidth: cacheWidth,
        cacheHeight: cacheHeight,
        errorBuilder: (_, __, ___) => const SizedBox.expand(),
      );
    },
  );
}

/// One opaque light well + [BoxFit.contain] image (cards, grids, detail).
Widget wardrobeItemImage({
  required Map<String, dynamic> data,
  required String imageUrl,
  required bool showSpinner,
  BoxFit fit = BoxFit.contain,
  EdgeInsets padding = wardrobeTileImagePadding,
  Color backgroundColor = wardrobeItemImageBackground,
  int? cacheWidth,
  int? cacheHeight,
}) {
  final trimmed = imageUrl.trim();

  Widget child;
  if (trimmed.isEmpty) {
    child = showSpinner
        ? const Center(
            child: WardrobeProcessingSpinner(size: 28, strokeWidth: 2),
          )
        : const SizedBox.expand();
  } else {
    final image = _networkImage(
      url: trimmed,
      data: data,
      showSpinner: showSpinner,
      fit: fit,
      cacheWidth: cacheWidth,
      cacheHeight: cacheHeight,
    );
    child = padding == EdgeInsets.zero
        ? image
        : Padding(padding: padding, child: image);
  }

  return ColoredBox(color: backgroundColor, child: child);
}
