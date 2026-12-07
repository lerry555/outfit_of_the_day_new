import 'wardrobe_image_url_priority.dart';

class StylistCardImageCandidate {
  const StylistCardImageCandidate({required this.url, this.storagePath});

  final String url;
  final String? storagePath;
}

/// Use only the published transparent catalog rendition, as on Home.
/// A legacy cutout may be the original camera photo with its background removed.
StylistCardImageCandidate? stylistApprovedCatalogImage(
  Map<String, dynamic> wardrobeDocument,
) {
  final url = approvedOutfitCatalogImageUrl(wardrobeDocument);
  if (url == null) return null;
  final photo = wardrobeDocument['catalogPhoto'] as Map;
  final variant = photo['transparentVariant'];
  final path =
      (isVerifiedCatalogCutout(wardrobeDocument)
              ? photo['candidateStoragePath']
              : variant is Map
              ? variant['storagePath']
              : null)
          ?.toString()
          .trim();
  return StylistCardImageCandidate(url: url, storagePath: path);
}
