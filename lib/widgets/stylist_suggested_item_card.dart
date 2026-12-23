import 'dart:typed_data';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_storage/firebase_storage.dart';
import 'package:flutter/material.dart';

import '../utils/stylist_card_image_priority.dart';
import 'home/home_luxury_palette.dart';

typedef StylistWardrobeItemWatch =
    Stream<Map<String, dynamic>?> Function(String itemId);

/// Visual priority is independent of outfit selection and historical order.
/// Prefer actual body slots before layers (jeans may be an outer leg layer).
int stylistDisplayItemOrder(Map<String, dynamic> item) {
  final slots = (item['bodySlots'] is List ? item['bodySlots'] as List : const []).map((s) => '$s').toSet();
  final layer = (item['layerPosition'] ?? '').toString().toLowerCase();
  final descriptor = [item['canonicalType'],item['canonicalFamily'],item['category'],item['subCategory'],item['name']]
      .whereType<String>().join(' ').toLowerCase().replaceAll('_', ' ');
  bool has(String pattern) => RegExp(pattern, unicode: true).hasMatch(descriptor);
  if (slots.contains('full_body')) return 35;
  if (slots.contains('lower_body') && !slots.contains('upper_body')) return 40;
  if (slots.contains('feet')) return 50;
  if (!slots.contains('upper_body') && has(r'nohav|rifl|jeans|pants|trousers|shorts|kraťas|sukň|skirt|bottom')) return 40;
  if (!slots.contains('upper_body') && has(r'footwear|shoe|boot|sneaker|topán|topan|tenis|obuv|čiž|ciz')) return 50;
  if ((item['accessoryGroup'] ?? '').toString().isNotEmpty && !slots.contains('upper_body')) return 60;
  if (layer == 'outer' || layer == 'shell' || has(r'jacket|coat|parka|puffer|windbreaker|anorak|blazer|bunda|kabát|kabat|sako|vetrovka')) return 10;
  if (layer == 'mid' || has(r'hoodie|sweatshirt|sweater|cardigan|jumper|pullover|mikina|sveter|kardig')) return 20;
  if (slots.contains('upper_body')) return 30;
  if (has(r'nohav|rifl|jeans|pants|trousers|shorts|kraťas|sukň|skirt|bottom')) return 40;
  if (has(r'footwear|shoe|boot|sneaker|topán|topan|tenis|obuv|čiž|ciz')) return 50;
  if (has(r'dress|šaty|overal|full body')) return 35;
  if (has(r'tričk|trick|t shirt|shirt|koše|blúz|tielko|tops?')) return 30;
  return 70;
}

List<Map<String, dynamic>> sortStylistDisplayItems(List<Map<String, dynamic>> items) {
  final indexed = items.indexed.toList();
  indexed.sort((a,b) {
    final cmp = stylistDisplayItemOrder(a.$2).compareTo(stylistDisplayItemOrder(b.$2));
    return cmp != 0 ? cmp : a.$1.compareTo(b.$1);
  });
  return indexed.map((entry) => entry.$2).toList(growable:false);
}

class StylistSuggestedOutfitList extends StatelessWidget {
  const StylistSuggestedOutfitList({
    super.key,
    required this.items,
    this.watchWardrobeItem,
    this.showItemReasons = false,
    this.onItemTap,
  });

  final List<Map<String, dynamic>> items;
  final bool showItemReasons;
  final StylistWardrobeItemWatch? watchWardrobeItem;
  final ValueChanged<Map<String, dynamic>>? onItemTap;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (index, item) in sortStylistDisplayItems(items).indexed) ...[
        if (index > 0)
          Divider(
            height: 1,
            thickness: 1,
            color: AppSurfacePalette.of(context).accent.withValues(alpha: 0.18),
          ),
        StylistSuggestedItemCard(
          key: ValueKey(_wardrobeId(item)),
          item: item,
          showReason: showItemReasons,
          watchWardrobeItem: watchWardrobeItem,
          onTap: onItemTap == null ? null : () => onItemTap!(item),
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
    this.showReason = false,
    this.onTap,
  });

  final Map<String, dynamic> item;
  final bool showReason;
  final StylistWardrobeItemWatch? watchWardrobeItem;
  final VoidCallback? onTap;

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
    final content = Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: LayoutBuilder(
        builder: (context, constraints) => Row(
          children: [
            SizedBox(
              width: constraints.maxWidth.isFinite
                  ? (constraints.maxWidth * 0.29).clamp(64.0, 112.0).toDouble()
                  : 96,
              height: constraints.maxWidth < 290 ? 82 : 100,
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
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    label,
                    style: TextStyle(
                      color: palette.textPrimary,
                      fontSize: 15,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  if (widget.showReason && reason.isNotEmpty) ...[
                    const SizedBox(height: 4),
                    Text(
                      reason,
                      style: TextStyle(
                        color: palette.textSecondary,
                        fontSize: 13.5,
                        height: 1.38,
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
    // Keep the thumbnail's widget tree mounted when clickability changes.
    // Reparenting a StreamBuilder on every pending turn would resubscribe
    // to its single-subscription stream and make the garments flicker.
    return InkWell(
      key: ValueKey('stylist-item-action-$id'),
      onTap: id.isEmpty || id.contains('/') ? null : widget.onTap,
      borderRadius: BorderRadius.circular(12),
      child: content,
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
