import 'package:flutter/material.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'stylist_suggested_item_card.dart';
import '../utils/stylist_card_image_priority.dart';
import 'home/home_luxury_palette.dart';

const stylistWardrobeReferenceLimit = 6;

String stylistReferenceLabel(Map<String, dynamic> item) {
  for (final field in ['name', 'typePretty', 'type', 'category']) {
    final s = item[field]?.toString().trim() ?? '';
    if (s.isNotEmpty) return s;
  }
  return 'Kúsok zo šatníka';
}

class StylistReferenceThumbnail extends StatelessWidget {
  const StylistReferenceThumbnail({super.key, required this.item});
  final Map<String, dynamic> item;
  @override
  Widget build(BuildContext context) {
    final image = stylistApprovedCatalogImage(item);
    const placeholder = Icon(Icons.checkroom_outlined, size: 23);
    return SizedBox.square(
      dimension: 46,
      child: image == null
          ? placeholder
          : Image.network(
              image.url,
              fit: BoxFit.contain,
              cacheWidth: 140,
              errorBuilder: (_, _, _) => placeholder,
            ),
    );
  }
}

class StylistWardrobeReferencePicker extends StatefulWidget {
  const StylistWardrobeReferencePicker({
    super.key,
    required this.loadItems,
    this.selected = const [],
  });
  final Future<List<Map<String, dynamic>>> Function() loadItems;
  final List<Map<String, dynamic>> selected;
  @override
  State<StylistWardrobeReferencePicker> createState() =>
      _StylistWardrobeReferencePickerState();
}

class _StylistWardrobeReferencePickerState
    extends State<StylistWardrobeReferencePicker> {
  late Future<List<Map<String, dynamic>>> _items;
  final _query = TextEditingController();
  late final _selected = <String, Map<String, dynamic>>{
    for (final item in widget.selected)
      if (item['id'] is String) item['id'] as String: item,
  };

  @override
  void initState() {
    super.initState();
    _items = widget.loadItems();
  }

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          12,
          16,
          12 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: SizedBox(
          height: MediaQuery.sizeOf(context).height * 0.62,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'Vybrať zo šatníka',
                      style: TextStyle(
                        color: palette.textPrimary,
                        fontSize: 19,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: 'Zavrieť',
                    onPressed: () => Navigator.pop(context),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
              TextField(
                controller: _query,
                onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(
                  hintText: 'Hľadať v šatníku',
                  prefixIcon: Icon(Icons.search),
                ),
              ),
              const SizedBox(height: 8),
              Expanded(
                child: FutureBuilder<List<Map<String, dynamic>>>(
                  future: _items,
                  builder: (context, snapshot) {
                    if (snapshot.connectionState != ConnectionState.done) {
                      return const Center(child: CircularProgressIndicator());
                    }
                    if (snapshot.hasError) {
                      return Center(
                        child: TextButton(
                          onPressed: () =>
                              setState(() => _items = widget.loadItems()),
                          child: const Text(
                            'Šatník sa nenačítal. Skúsiť znova.',
                          ),
                        ),
                      );
                    }
                    final q = _query.text.trim().toLowerCase();
                    final rows =
                        (snapshot.data ?? const <Map<String, dynamic>>[])
                            .where(
                              (item) =>
                                  item['id'] is String &&
                                  item['id'].toString().isNotEmpty,
                            )
                            .where(
                              (item) =>
                                  q.isEmpty ||
                                  [
                                    stylistReferenceLabel(item),
                                    item['typePretty'],
                                    item['category'],
                                    item['brand'],
                                    item['colors'],
                                  ].join(' ').toLowerCase().contains(q),
                            )
                            .toList(growable: false);
                    if (rows.isEmpty)
                      return Center(
                        child: Text(
                          q.isEmpty
                              ? 'V šatníku zatiaľ nič nie je.'
                              : 'Nenašiel som žiadny kúsok.',
                          style: TextStyle(color: palette.textPrimary),
                        ),
                      );
                    return ListView.builder(
                      keyboardDismissBehavior:
                          ScrollViewKeyboardDismissBehavior.onDrag,
                      itemCount: rows.length,
                      itemBuilder: (context, index) {
                        final item = rows[index];
                        final id = item['id'] as String;
                        final isSelected = _selected.containsKey(id);
                        return CheckboxListTile(
                          key: ValueKey('wardrobe-reference-$id'),
                          contentPadding: const EdgeInsets.symmetric(
                            horizontal: 6,
                          ),
                          secondary: StylistReferenceThumbnail(item: item),
                          title: Text(
                            stylistReferenceLabel(item),
                            style: TextStyle(color: palette.textPrimary),
                          ),
                          value: isSelected,
                          onChanged:
                              !isSelected &&
                                  _selected.length >=
                                      stylistWardrobeReferenceLimit
                              ? null
                              : (_) => setState(() {
                                  if (isSelected) {
                                    _selected.remove(id);
                                  } else {
                                    _selected[id] = item;
                                  }
                                }),
                        );
                      },
                    );
                  },
                ),
              ),
              FilledButton(
                key: const ValueKey('stylist-confirm-wardrobe-references'),
                onPressed: _selected.isEmpty && widget.selected.isEmpty
                    ? null
                    : () => Navigator.pop(
                        context,
                        _selected.values.toList(growable: false),
                      ),
                child: Text(
                  _selected.isEmpty
                      ? 'Odstrániť výber'
                      : 'Priložiť (${_selected.length}/$stylistWardrobeReferenceLimit)',
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Saved messages retain only the ID and label. Resolve the current approved
/// thumbnail from the signed-in user's wardrobe rather than persisting a URL.
class StylistSavedWardrobeReferenceThumbnail extends StatefulWidget {
  const StylistSavedWardrobeReferenceThumbnail({
    super.key,
    required this.item,
    this.watchItem,
  });
  final Map<String, dynamic> item;
  final StylistWardrobeItemWatch? watchItem;

  @override
  State<StylistSavedWardrobeReferenceThumbnail> createState() =>
      _StylistSavedWardrobeReferenceThumbnailState();
}

class _StylistSavedWardrobeReferenceThumbnailState
    extends State<StylistSavedWardrobeReferenceThumbnail> {
  late final Stream<Map<String, dynamic>?>? _item = _watch();

  Stream<Map<String, dynamic>?>? _watch() {
    final id = widget.item['id'];
    if (id is! String ||
        id.isEmpty ||
        id.contains('/') ||
        stylistApprovedCatalogImage(widget.item) != null)
      return null;
    if (widget.watchItem case final watch?) return watch(id);
    return FirebaseAuth.instance.authStateChanges().asyncExpand((user) {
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
    if (_item == null) return StylistReferenceThumbnail(item: widget.item);
    return StreamBuilder<Map<String, dynamic>?>(
      stream: _item,
      builder: (context, snapshot) =>
          StylistReferenceThumbnail(item: snapshot.data ?? widget.item),
    );
  }
}
