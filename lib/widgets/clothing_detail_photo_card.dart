import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../Services/clothing_analyzer_pipeline.dart';
import '../utils/wardrobe_image_processing.dart';
import '../utils/wardrobe_image_url_priority.dart';

typedef ClothingDetailPhotos = ({
  String? catalogUrl,
  String? originalUrl,
  String? originalStoragePath,
});

/// Keep the two faces distinct. In particular, never fall back from a failed
/// catalog load to the upload and never mistake a derivative for the upload.
ClothingDetailPhotos clothingDetailPhotos(
  Map<String, dynamic> item, {
  required String ownerId,
}) {
  final catalog =
      approvedOutfitCatalogImageUrl(item) ?? approvedCatalogPhotoUrl(item);
  final declaredPath = (item['storagePath'] ?? '').toString().trim();

  String? imageUrl(String key) {
    final raw = (item[key] ?? '').toString().trim();
    final uri = Uri.tryParse(raw);
    if (uri == null ||
        (uri.scheme != 'https' && uri.scheme != 'http') ||
        uri.host.isEmpty ||
        raw == catalog) {
      return null;
    }
    return raw;
  }

  final explicitOriginal = imageUrl('originalImageUrl');
  final ownedSource = imageUrl('imageUrl');
  final sourcePath = declaredPath.isNotEmpty
      ? declaredPath
      : ClothingAnalyzerPipeline.storagePathFromFirebaseUrl(explicitOriginal) ??
            ClothingAnalyzerPipeline.storagePathFromFirebaseUrl(ownedSource);
  if (ClothingAnalyzerPipeline.isOwnedAnalyzerStoragePath(sourcePath) &&
      sourcePath!.split('/')[1] == ownerId) {
    for (final url in [explicitOriginal, ownedSource]) {
      if (ClothingAnalyzerPipeline.storagePathFromFirebaseUrl(url) ==
          sourcePath) {
        return (
          catalogUrl: catalog,
          originalUrl: url,
          originalStoragePath: null,
        );
      }
    }
    // Two-sided detail is owner-only. Let Firebase authorize the source path
    // on demand when an older document does not carry its download URL.
    return (
      catalogUrl: catalog,
      originalUrl: null,
      originalStoragePath: sourcePath,
    );
  }

  final isKnownDerivative = const [
    'cleanImageUrl',
    'cutoutImageUrl',
    'productImageUrl',
  ].any((key) => explicitOriginal != null && explicitOriginal == imageUrl(key));
  return (
    catalogUrl: catalog,
    originalUrl: sourcePath == null && !isKnownDerivative
        ? explicitOriginal
        : null,
    originalStoragePath: null,
  );
}

class ClothingDetailPhotoCard extends StatefulWidget {
  const ClothingDetailPhotoCard({
    super.key,
    required this.photos,
    required this.resolveOriginal,
    required this.isProcessing,
  });

  final ClothingDetailPhotos photos;
  final Future<String> Function(String) resolveOriginal;
  final bool isProcessing;

  @override
  State<ClothingDetailPhotoCard> createState() =>
      _ClothingDetailPhotoCardState();
}

class _ClothingDetailPhotoCardState extends State<ClothingDetailPhotoCard>
    with SingleTickerProviderStateMixin {
  late final _flip = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 320),
  );
  bool _originalSelected = false;
  Future<String>? _sourceUrl;

  @override
  void didUpdateWidget(covariant ClothingDetailPhotoCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.photos.originalStoragePath !=
            widget.photos.originalStoragePath ||
        oldWidget.photos.originalUrl != widget.photos.originalUrl) {
      _sourceUrl = null;
      if (widget.photos.originalStoragePath == null &&
          widget.photos.originalUrl == null) {
        _originalSelected = false;
        _flip.value = 0;
      } else if (_originalSelected) {
        _loadOriginal();
      }
    }
  }

  void _loadOriginal() {
    final path = widget.photos.originalStoragePath;
    if (widget.photos.originalUrl == null && path != null) {
      _sourceUrl ??= widget.resolveOriginal(path);
    }
  }

  void _toggle() {
    setState(() {
      _originalSelected = !_originalSelected;
      if (_originalSelected) _loadOriginal();
    });
    final target = _originalSelected ? 1.0 : 0.0;
    if (MediaQuery.disableAnimationsOf(context)) {
      _flip.value = target;
    } else {
      _flip.animateTo(target, curve: Curves.easeInOut);
    }
  }

  @override
  void dispose() {
    _flip.dispose();
    super.dispose();
  }

  Widget _message(IconData icon, String label) => Center(
    child: Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 32),
          const SizedBox(height: 8),
          Text(label, textAlign: TextAlign.center),
        ],
      ),
    ),
  );

  Widget _image(String url, {required bool original}) => Image.network(
    url,
    key: ValueKey(url),
    semanticLabel: original ? 'Pôvodná fotka' : 'Katalógová fotka',
    fit: BoxFit.contain,
    width: double.infinity,
    height: double.infinity,
    cacheWidth: kWardrobeDetailImageCacheWidth,
    frameBuilder: (context, child, frame, synchronous) =>
        synchronous || frame != null
        ? child
        : const Center(child: CircularProgressIndicator()),
    errorBuilder: (_, _, _) => _message(
      Icons.broken_image_outlined,
      original
          ? 'Pôvodná fotka sa nenačítala'
          : 'Katalógová fotka sa nenačítala',
    ),
  );

  Widget _catalogFace() {
    final url = widget.photos.catalogUrl;
    if (url != null) return _image(url, original: false);
    if (widget.isProcessing) {
      return _message(
        Icons.hourglass_top,
        'Prebieha vytváranie katalógovej fotky',
      );
    }
    return _message(Icons.image_outlined, 'Katalógová fotka nie je dostupná');
  }

  Widget _originalFace() {
    final original = widget.photos.originalUrl;
    if (original != null) return _image(original, original: true);
    return FutureBuilder<String>(
      future: _sourceUrl,
      builder: (context, snapshot) {
        final url = snapshot.data;
        if (url != null && url.isNotEmpty) return _image(url, original: true);
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Center(child: CircularProgressIndicator());
        }
        return _message(
          Icons.broken_image_outlined,
          'Pôvodná fotka nie je dostupná',
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final canFlip =
        widget.photos.originalUrl != null ||
        widget.photos.originalStoragePath != null;
    return SizedBox(
      height: 320,
      width: double.infinity,
      child: Stack(
        fit: StackFit.expand,
        children: [
          AnimatedBuilder(
            animation: _flip,
            builder: (context, _) {
              final showOriginal = _flip.value >= .5;
              final angle = math.pi * (_flip.value - (showOriginal ? 1 : 0));
              return Transform(
                alignment: Alignment.center,
                transform: Matrix4.identity()
                  ..setEntry(3, 2, .001)
                  ..rotateY(angle),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(16),
                  child: ColoredBox(
                    color: colors.surface,
                    child: Padding(
                      padding: EdgeInsets.fromLTRB(
                        12,
                        canFlip ? 54 : 12,
                        12,
                        12,
                      ),
                      child: showOriginal ? _originalFace() : _catalogFace(),
                    ),
                  ),
                ),
              );
            },
          ),
          if (canFlip)
            PositionedDirectional(
              top: 4,
              end: 8,
              child: TextButton.icon(
                onPressed: _toggle,
                style: TextButton.styleFrom(
                  backgroundColor: colors.primaryContainer,
                  foregroundColor: colors.onPrimaryContainer,
                ),
                icon: const Icon(Icons.flip_camera_android_outlined, size: 18),
                label: Text(
                  _originalSelected ? 'Katalógová fotka' : 'Originál',
                ),
              ),
            ),
        ],
      ),
    );
  }
}
