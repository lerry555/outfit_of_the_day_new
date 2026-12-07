import 'dart:typed_data';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_storage/firebase_storage.dart';
import 'package:flutter/material.dart';

import '../utils/stylist_card_image_priority.dart';
import 'home/home_luxury_palette.dart';

typedef StylistWardrobeItemWatch =
    Stream<Map<String, dynamic>?> Function(String itemId);

class StylistSuggestedOutfitList extends StatelessWidget {
  const StylistSuggestedOutfitList({
    super.key,
    required this.items,
    this.watchWardrobeItem,
  });

  final List<Map<String, dynamic>> items;
  final StylistWardrobeItemWatch? watchWardrobeItem;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (index, item) in items.indexed) ...[
        if (index > 0) const SizedBox(height: 8),
        StylistSuggestedItemCard(
          item: item,
          watchWardrobeItem: watchWardrobeItem,
        ),
      ],
    ],
  );
}

class StylistSuggestedItemCard extends StatefulWidget {
  const StylistSuggestedItemCard({
    super.key,
    required this.item,
    this.watchWardrobeItem,
  });

  final Map<String, dynamic> item;
  final StylistWardrobeItemWatch? watchWardrobeItem;

  @override
  State<StylistSuggestedItemCard> createState() =>
      _StylistSuggestedItemCardState();
}

String _wardrobeId(Map<String, dynamic> item) =>
    (item['id'] ?? item['wardrobeItemId'] ?? item['itemId'] ?? '')
        .toString()
        .trim();

class _StylistSuggestedItemCardState extends State<StylistSuggestedItemCard> {
  Stream<Map<String, dynamic>?>? _wardrobe;

  @override
  void initState() {
    super.initState();
    _watchWardrobe();
  }

  @override
  void didUpdateWidget(covariant StylistSuggestedItemCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_wardrobeId(oldWidget.item) != _wardrobeId(widget.item) ||
        oldWidget.watchWardrobeItem != widget.watchWardrobeItem) {
      _watchWardrobe();
    }
  }

  void _watchWardrobe() {
    final id = _wardrobeId(widget.item);
    _wardrobe = null;
    if (id.isEmpty || id.contains('/')) return;
    if (widget.watchWardrobeItem case final watch?) {
      _wardrobe = watch(id);
      return;
    }
    _wardrobe = FirebaseAuth.instance.authStateChanges().asyncExpand((user) {
      // asyncExpand waits for an inner stream to close. Use one read so auth
      // changes cannot leave a previous account's long-lived listener active.
      if (user == null) return Stream.value(null);
      return FirebaseFirestore.instance
          .collection('users')
          .doc(user.uid)
          .collection('wardrobe')
          .doc(id)
          .get()
          .asStream()
          .map((doc) => doc.data());
    });
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final label =
        (widget.item['name'] ??
                widget.item['label'] ??
                widget.item['category'] ??
                'Kúsok')
            .toString();
    // The simple stylist returns a user-facing, item-bound explanation.
    // Do not display internal selection codes as prose for older outfits.
    final reason = (widget.item['stylistSelectionReason'] ?? '')
        .toString()
        .trim();
    final id = _wardrobeId(widget.item);
    return DecoratedBox(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(12),
        color: palette.surfaceElevated,
      ),
      child: Padding(
        padding: const EdgeInsets.all(8),
        child: Row(
          children: [
            SizedBox(
              width: 68,
              height: 74,
              child: StreamBuilder<Map<String, dynamic>?>(
                key: ValueKey(id),
                stream: _wardrobe,
                builder: (context, snapshot) {
                  final document = snapshot.data;
                  final image = document == null || snapshot.hasError
                      ? null
                      : stylistApprovedCatalogImage({...document, '__id': id});
                  final placeholder = Icon(
                    Icons.checkroom_outlined,
                    color: palette.textSecondary,
                    size: 23,
                  );
                  if (image == null) return placeholder;
                  return _StylistCatalogThumbnail(
                    key: ValueKey((image.url, image.storagePath)),
                    image: image,
                    placeholder: placeholder,
                  );
                },
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    label,
                    style: TextStyle(
                      color: palette.textPrimary,
                      fontSize: 13,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  if (reason.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      reason,
                      style: TextStyle(
                        color: palette.textSecondary,
                        fontSize: 12.5,
                        height: 1.3,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StylistCatalogThumbnail extends StatefulWidget {
  const _StylistCatalogThumbnail({
    super.key,
    required this.image,
    required this.placeholder,
  });

  final StylistCardImageCandidate image;
  final Widget placeholder;

  @override
  State<_StylistCatalogThumbnail> createState() =>
      _StylistCatalogThumbnailState();
}

class _StylistCatalogThumbnailState extends State<_StylistCatalogThumbnail> {
  static const int _maxStorageImageBytes = 15 * 1024 * 1024;
  Future<Uint8List?>? _storageBytes;

  Future<Uint8List?> _loadStorage(String path) async {
    try {
      return await FirebaseStorage.instance
          .ref(path)
          .getData(_maxStorageImageBytes)
          .timeout(const Duration(seconds: 6));
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) => Image.network(
    widget.image.url,
    fit: BoxFit.contain,
    cacheWidth: 240,
    errorBuilder: (context, _, _) {
      final path = widget.image.storagePath;
      if (path == null || path.isEmpty) return widget.placeholder;
      return FutureBuilder<Uint8List?>(
        future: _storageBytes ??= _loadStorage(path),
        builder: (context, snapshot) {
          final bytes = snapshot.data;
          if (bytes == null || bytes.isEmpty) return widget.placeholder;
          return Image.memory(
            bytes,
            fit: BoxFit.contain,
            cacheWidth: 240,
            errorBuilder: (_, _, _) => widget.placeholder,
          );
        },
      );
    },
  );
}
