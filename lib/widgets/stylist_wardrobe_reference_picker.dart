import 'package:flutter/material.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'stylist_suggested_item_card.dart';
import '../utils/stylist_card_image_priority.dart';
import '../constants/app_constants.dart';
import '../data/clothing_knowledge_base.dart';
import '../domain/wardrobe_v2/wardrobe_ontology_v2.dart';
import 'home/home_luxury_palette.dart';

const stylistWardrobeReferenceLimit = 6;

String stylistReferenceLabel(Map<String, dynamic> item) {
  for (final field in ['name', 'typePretty', 'type', 'category']) {
    final s = item[field]?.toString().trim() ?? '';
    if (s.isNotEmpty) return s;
  }
  return 'Kúsok zo šatníka';
}

// Keep the picker in the same display taxonomy as the actual wardrobe. V2
// canonical identity is authoritative, even if a legacy category is stale.
// This is read-only grouping: never mutate the item's stored metadata or ID.
typedef _ReferenceGroup = ({String category, String subcategory});
const _otherCategory = '__other__';
final _referenceCategories = categoryTree.values
    .expand((keys) => keys)
    .toList();

String _referenceText(dynamic value) => value is String ? value.trim() : '';

String _referenceKnownKey(dynamic value, Map<String, String> labels) {
  final raw = _referenceText(value);
  if (labels.containsKey(raw)) return raw;
  for (final entry in labels.entries) {
    if (entry.value.toLowerCase() == raw.toLowerCase()) return entry.key;
  }
  return '';
}

_ReferenceGroup _referenceGrouping(
  Map<String, dynamic> item,
  WardrobeOntologyV2? ontology,
) {
  final canonical = ClothingKnowledgeBase.itemCanonicalType(item);
  final definition = canonical == null ? null : ontology?.definition(canonical);
  final kb = ClothingKnowledgeBase.resolveClothingType(
    canonicalType: canonical,
    primaryType: _referenceText(item['primary_type']),
    typePretty: _referenceText(item['typePretty'] ?? item['type_pretty']),
    type: _referenceText(item['type']),
  );
  final projection =
      definition?.uiProjection ??
      (item['uiProjection'] is Map ? item['uiProjection'] as Map : null);
  final category = _referenceKnownKey(
    definition?.uiProjection['category'] ??
        kb?.category ??
        projection?['category'] ??
        item['categoryKey'] ??
        item['category'],
    categoryLabels,
  );
  final sub = _referenceKnownKey(
    definition?.uiProjection['subcategory'] ??
        kb?.subcategory ??
        projection?['subcategory'] ??
        item['subCategoryKey'] ??
        item['subCategory'],
    subCategoryLabels,
  );
  // Unknown metadata does not hide a selectable item or create a misleading
  // category. Recognize a valid subcategory only in its owning category.
  final categoryKey = category.isNotEmpty ? category : _otherCategory;
  final subKey =
      (subCategoryTree[categoryKey] ?? const <String>[]).contains(sub)
      ? sub
      : '';
  return (category: categoryKey, subcategory: subKey);
}

String _referenceCategoryLabel(_ReferenceGroup group) =>
    categoryLabels[group.category] ?? 'Ostatné kúsky';
String _referenceSubcategoryLabel(_ReferenceGroup group) =>
    subCategoryLabels[group.subcategory] ?? '';

int _referenceRank(String value, List<String> order) {
  final index = order.indexOf(value);
  return index < 0 ? order.length : index;
}

int _compareReferenceGroups(_ReferenceGroup a, _ReferenceGroup b) {
  final categories = _referenceRank(
    a.category,
    _referenceCategories,
  ).compareTo(_referenceRank(b.category, _referenceCategories));
  if (categories != 0) return categories;
  final order = subCategoryTree[a.category] ?? const <String>[];
  return _referenceRank(
    a.subcategory,
    order,
  ).compareTo(_referenceRank(b.subcategory, order));
}

// A flat, lazy list retains one scrollable and stable item IDs even for a
// wardrobe with many categories; no nested scroll or eager grid construction.
typedef _ReferenceRow = ({
  String? heading,
  bool categoryHeading,
  Map<String, dynamic>? item,
  String key,
});
List<_ReferenceRow> _groupedReferenceRows(
  List<Map<String, dynamic>> items,
  WardrobeOntologyV2? ontology,
  String query,
) {
  final grouped = <_ReferenceGroup, List<Map<String, dynamic>>>{};
  final seen = <String>{};
  for (final item in items) {
    final id = item['id'];
    if (id is! String || id.trim().isEmpty || !seen.add(id)) continue;
    final group = _referenceGrouping(item, ontology);
    if (query.isNotEmpty &&
        ![
          stylistReferenceLabel(item),
          item['typePretty'],
          item['category'],
          item['brand'],
          item['colors'],
          item['color'],
          _referenceCategoryLabel(group),
          _referenceSubcategoryLabel(group),
        ].join(' ').toLowerCase().contains(query))
      continue;
    grouped.putIfAbsent(group, () => []).add(item);
  }
  final sorted = grouped.keys.toList()..sort(_compareReferenceGroups);
  final rows = <_ReferenceRow>[];
  String? previousCategory;
  for (final group in sorted) {
    if (previousCategory != group.category) {
      rows.add((
        heading: _referenceCategoryLabel(group),
        categoryHeading: true,
        item: null,
        key: 'category-${group.category}',
      ));
      previousCategory = group.category;
    }
    final subgroup = _referenceSubcategoryLabel(group);
    if (subgroup.isNotEmpty && subgroup != _referenceCategoryLabel(group)) {
      rows.add((
        heading: subgroup,
        categoryHeading: false,
        item: null,
        key: 'subcategory-${group.category}-${group.subcategory}',
      ));
    }
    for (final item in grouped[group]!) {
      rows.add((
        heading: null,
        categoryHeading: false,
        item: item,
        key: 'wardrobe-reference-${item['id']}',
      ));
    }
  }
  return rows;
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
          : StylistCatalogThumbnail(
              key: ValueKey((image.url, image.storagePath)),
              image: image,
              placeholder: placeholder,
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
  late Future<
    ({List<Map<String, dynamic>> items, WardrobeOntologyV2? ontology})
  >
  _items;

  Future<({List<Map<String, dynamic>> items, WardrobeOntologyV2? ontology})>
  _load() async {
    final ontology = WardrobeOntologyV2.load().then<WardrobeOntologyV2?>(
      (value) => value,
      onError: (Object _) => null,
    );
    final items = await widget.loadItems();
    return (items: items, ontology: await ontology);
  }

  final _query = TextEditingController();
  late final _selected = <String, Map<String, dynamic>>{
    for (final item in widget.selected)
      if (item['id'] is String) item['id'] as String: item,
  };

  @override
  void initState() {
    super.initState();
    _items = _load();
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
                child:
                    FutureBuilder<
                      ({
                        List<Map<String, dynamic>> items,
                        WardrobeOntologyV2? ontology,
                      })
                    >(
                      future: _items,
                      builder: (context, snapshot) {
                        if (snapshot.connectionState != ConnectionState.done) {
                          return const Center(
                            child: CircularProgressIndicator(),
                          );
                        }
                        if (snapshot.hasError) {
                          return Center(
                            child: TextButton(
                              onPressed: () => setState(() => _items = _load()),
                              child: const Text(
                                'Šatník sa nenačítal. Skúsiť znova.',
                              ),
                            ),
                          );
                        }
                        final q = _query.text.trim().toLowerCase();
                        final rows = _groupedReferenceRows(
                          snapshot.data?.items ?? const [],
                          snapshot.data?.ontology,
                          q,
                        );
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
                            final row = rows[index];
                            final item = row.item;
                            if (item == null) {
                              return Semantics(
                                header: true,
                                child: Padding(
                                  key: ValueKey(row.key),
                                  padding: EdgeInsets.fromLTRB(
                                    6,
                                    row.categoryHeading ? 16 : 6,
                                    6,
                                    3,
                                  ),
                                  child: Text(
                                    row.heading!,
                                    style: TextStyle(
                                      color: row.categoryHeading
                                          ? palette.textPrimary
                                          : palette.textSecondary,
                                      fontSize: row.categoryHeading ? 15 : 12,
                                      fontWeight: row.categoryHeading
                                          ? FontWeight.w700
                                          : FontWeight.w500,
                                    ),
                                  ),
                                ),
                              );
                            }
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
      builder: (context, snapshot) => StylistReferenceThumbnail(
        // Document data does not contain its Firestore document ID. Supply
        // the authoritative ID from the same signed-in wardrobe lookup.
        item: snapshot.data == null || snapshot.hasError
            ? widget.item
            : {...snapshot.data!, '__id': widget.item['id']},
      ),
    );
  }
}
