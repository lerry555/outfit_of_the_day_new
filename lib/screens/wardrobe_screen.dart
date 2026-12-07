import 'dart:async';
import '../app/app_appearance.dart';
import 'package:flutter/material.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_storage/firebase_storage.dart';
import '../domain/wardrobe_v2/wardrobe_item_v2.dart';
import '../domain/wardrobe_v2/wardrobe_v2_adapters.dart';
import '../domain/wardrobe_v2/wardrobe_set_v2.dart';
import '../Services/wardrobe_set_repository.dart';

import 'package:outfitofTheDay/constants/app_constants.dart';
import 'package:outfitofTheDay/screens/clothing_detail_screen.dart';
import 'package:outfitofTheDay/data/clothing_knowledge_base.dart';
import 'package:outfitofTheDay/utils/wardrobe_image_processing.dart';
import 'package:outfitofTheDay/utils/wardrobe_image_url_priority.dart';
import '../utils/wardrobe_disk_image.dart';
import 'package:outfitofTheDay/utils/wardrobe_list_utils.dart';
import 'package:outfitofTheDay/widgets/wardrobe_processing_spinner.dart';
import 'package:outfitofTheDay/widgets/wardrobe_arc_cover_flow.dart';
import '../widgets/showroom_icon.dart';

bool _wardrobeV2MatchesSearch(
  Map<String, dynamic> data,
  String query,
  String Function(String) normalize,
) {
  final q = normalize(query);
  if (q.isEmpty) return true;
  try {
    final item = WardrobeItemV2.fromMap(data);
    final humanLabels = <String>[
      (data['name'] ?? '').toString(),
      (data['brand'] ?? '').toString(),
      (data['categoryLabel'] ?? '').toString(),
      (data['subCategoryLabel'] ?? '').toString(),
    ];
    final searchable = <String>{
      ...WardrobeSearchProjectionV2.tokens(item),
      ...humanLabels,
    }.join(' ');
    return normalize(searchable).contains(q);
  } catch (_) {
    return false;
  }
}

bool _wardrobeItemBelongsToMainGroup(
  Map<String, dynamic> data,
  String mainGroupKey,
) {
  final direct = (data['mainGroup'] ?? data['mainGroupKey'] ?? '').toString();
  if (direct == mainGroupKey) return true;
  final projected = data['uiProjection'];
  if (projected is Map &&
      (projected['mainCategory'] ?? '').toString() == mainGroupKey) {
    return true;
  }
  final categoryKey = ClothingKnowledgeBase.wardrobeDisplayCategoryKey(data);
  return (categoryTree[mainGroupKey] ?? const <String>[]).contains(categoryKey);
}

String _wardrobeNormalizeText(String input) {
  final lower = input.toLowerCase();

  const from = 'áäčďéěíĺľňóôŕřšťúůýžÁÄČĎÉĚÍĹĽŇÓÔŔŘŠŤÚŮÝŽ';
  const to = 'aacdeeillnoorrstuuyzAACDEEILLNOORRSTUUYZ';

  var result = lower;
  for (var i = 0; i < from.length; i++) {
    result = result.replaceAll(from[i], to[i].toLowerCase());
  }
  return result;
}

String? _legacyMainToNewMainGroup(String legacyMain) {
  final lm = _wardrobeNormalizeText(legacyMain);
  if (lm == _wardrobeNormalizeText('Vrch') ||
      lm == _wardrobeNormalizeText('Spodok')) {
    return 'oblecenie';
  }
  if (lm == _wardrobeNormalizeText('Obuv')) return 'obuv';
  if (lm == _wardrobeNormalizeText('Doplnky')) return 'doplnky';
  return null;
}

Map<String, String?> _legacyCategoryToNewKeys(
  String legacyCategory,
  String mainGroup,
) {
  final lc = _wardrobeNormalizeText(legacyCategory);

  if (mainGroup == 'oblecenie') {
    if (lc.contains(_wardrobeNormalizeText('tričko')) ||
        lc.contains(_wardrobeNormalizeText('tricko')) ||
        lc.contains('tshirt')) {
      return {'categoryKey': 'tricka_topy', 'subCategoryKey': 'tricko'};
    }
    if (lc.contains(_wardrobeNormalizeText('košeľa')) ||
        lc.contains(_wardrobeNormalizeText('kosela')) ||
        lc.contains('shirt')) {
      return {'categoryKey': 'kosele', 'subCategoryKey': 'kosela_klasicka'};
    }
    if (lc.contains(_wardrobeNormalizeText('mikina')) ||
        lc.contains('hoodie') ||
        lc.contains('sweat')) {
      return {'categoryKey': 'mikiny', 'subCategoryKey': 'mikina_klasicka'};
    }
    if (lc.contains(_wardrobeNormalizeText('sveter')) ||
        lc.contains(_wardrobeNormalizeText('svetre')) ||
        lc.contains(_wardrobeNormalizeText('rolák')) ||
        lc.contains(_wardrobeNormalizeText('rolak'))) {
      return {'categoryKey': 'svetre', 'subCategoryKey': 'sveter_rolak'};
    }
    if (lc.contains(_wardrobeNormalizeText('bunda')) ||
        lc.contains(_wardrobeNormalizeText('kabát')) ||
        lc.contains(_wardrobeNormalizeText('kabat')) ||
        lc.contains('jacket') ||
        lc.contains('coat')) {
      return {
        'categoryKey': 'bundy_kabaty',
        'subCategoryKey': 'bunda_prechodna',
      };
    }
    if (lc.contains(_wardrobeNormalizeText('nohavice')) ||
        lc.contains(_wardrobeNormalizeText('rifle')) ||
        lc.contains('jeans') ||
        lc.contains('pants')) {
      return {'categoryKey': 'nohavice_rifle', 'subCategoryKey': 'rifle'};
    }
    if (lc.contains(_wardrobeNormalizeText('šortky')) ||
        lc.contains(_wardrobeNormalizeText('sortky')) ||
        lc.contains(_wardrobeNormalizeText('kraťasy')) ||
        lc.contains(_wardrobeNormalizeText('kratasy')) ||
        lc.contains(_wardrobeNormalizeText('sukňa')) ||
        lc.contains(_wardrobeNormalizeText('sukna'))) {
      return {'categoryKey': 'sortky_sukne', 'subCategoryKey': 'sortky'};
    }
    if (lc.contains(_wardrobeNormalizeText('šaty')) ||
        lc.contains(_wardrobeNormalizeText('saty')) ||
        lc.contains('dress') ||
        lc.contains(_wardrobeNormalizeText('overal'))) {
      return {'categoryKey': 'saty_overaly', 'subCategoryKey': 'saty_kratke'};
    }
    return {'categoryKey': null, 'subCategoryKey': null};
  }

  if (mainGroup == 'obuv') {
    if (lc.contains(_wardrobeNormalizeText('tenisky')) ||
        lc.contains('sneaker')) {
      return {'categoryKey': 'tenisky', 'subCategoryKey': 'tenisky_fashion'};
    }
    if (lc.contains(_wardrobeNormalizeText('čižmy')) ||
        lc.contains(_wardrobeNormalizeText('cizmy')) ||
        lc.contains('boots')) {
      return {'categoryKey': 'cizmy', 'subCategoryKey': 'cizmy_clenkove'};
    }
    if (lc.contains(_wardrobeNormalizeText('sandále')) ||
        lc.contains(_wardrobeNormalizeText('sandale')) ||
        lc.contains('sandal')) {
      return {'categoryKey': 'letna_obuv', 'subCategoryKey': 'sandale'};
    }
    return {'categoryKey': null, 'subCategoryKey': null};
  }

  if (mainGroup == 'doplnky') {
    if (lc.contains(_wardrobeNormalizeText('čiapka')) ||
        lc.contains(_wardrobeNormalizeText('ciapka')) ||
        lc.contains('beanie')) {
      return {'categoryKey': 'dopl_hlava', 'subCategoryKey': 'ciapka'};
    }
    if (lc.contains(_wardrobeNormalizeText('šál')) ||
        lc.contains(_wardrobeNormalizeText('sal')) ||
        lc.contains('scarf')) {
      return {'categoryKey': 'dopl_saly_rukavice', 'subCategoryKey': 'sal'};
    }
    if (lc.contains(_wardrobeNormalizeText('rukavice')) ||
        lc.contains('gloves')) {
      return {
        'categoryKey': 'dopl_saly_rukavice',
        'subCategoryKey': 'rukavice',
      };
    }
    if (lc.contains(_wardrobeNormalizeText('opasok')) || lc.contains('belt')) {
      return {'categoryKey': 'dopl_ostatne', 'subCategoryKey': 'opasok'};
    }
    if (lc.contains(_wardrobeNormalizeText('okuliare')) ||
        lc.contains('glasses')) {
      return {
        'categoryKey': 'dopl_ostatne',
        'subCategoryKey': 'slnecne_okuliare',
      };
    }
    return {'categoryKey': null, 'subCategoryKey': null};
  }

  if (mainGroup == 'sport') {
    return {'categoryKey': 'sport_oblecenie', 'subCategoryKey': 'sport_tricko'};
  }

  return {'categoryKey': null, 'subCategoryKey': null};
}

Map<String, dynamic> normalizeKeysForDisplay(Map<String, dynamic> input) {
  final data = Map<String, dynamic>.from(input);

  final String? mainGroup = data['mainGroup'] as String?;
  final String? categoryKey = data['categoryKey'] as String?;
  final String? subCategoryKey = data['subCategoryKey'] as String?;

  if (mainGroup != null &&
      categoryKey != null &&
      subCategoryKey != null &&
      mainCategoryGroups.containsKey(mainGroup)) {
    data['mainGroupLabel'] =
        (data['mainGroupLabel'] as String?) ??
        (mainCategoryGroups[mainGroup] ?? mainGroup);
    data['categoryLabel'] =
        (data['categoryLabel'] as String?) ??
        (categoryLabels[categoryKey] ?? categoryKey);
    data['subCategoryLabel'] =
        (data['subCategoryLabel'] as String?) ??
        (subCategoryLabels[subCategoryKey] ?? subCategoryKey);
    return data;
  }

  final String? categoryLabel = data['categoryLabel'] as String?;
  final String? subLabel = data['subCategoryLabel'] as String?;
  final String? mainLabel = data['mainGroupLabel'] as String?;

  String? mgKey;
  if (mainLabel != null && mainLabel.isNotEmpty) {
    mgKey = mainCategoryGroups.entries
        .firstWhere(
          (e) =>
              _wardrobeNormalizeText(e.value) ==
              _wardrobeNormalizeText(mainLabel),
          orElse: () => const MapEntry('', ''),
        )
        .key;
    if (mgKey.isEmpty) mgKey = null;
  }

  String? ck;
  if (categoryLabel != null && categoryLabel.isNotEmpty) {
    ck = categoryLabels.entries
        .firstWhere(
          (e) =>
              _wardrobeNormalizeText(e.value) ==
              _wardrobeNormalizeText(categoryLabel),
          orElse: () => const MapEntry('', ''),
        )
        .key;
    if (ck.isEmpty) ck = null;
  }

  String? sk;
  if (subLabel != null && subLabel.isNotEmpty) {
    sk = subCategoryLabels.entries
        .firstWhere(
          (e) =>
              _wardrobeNormalizeText(e.value) ==
              _wardrobeNormalizeText(subLabel),
          orElse: () => const MapEntry('', ''),
        )
        .key;
    if (sk.isEmpty) sk = null;
  }

  final String legacyMain = (data['mainCategory'] as String?) ?? '';
  final String legacyCat = (data['category'] as String?) ?? '';

  var mgKeyResolved = mgKey ?? _legacyMainToNewMainGroup(legacyMain);

  if (mgKeyResolved != null && mgKeyResolved.isNotEmpty) {
    final mapped = _legacyCategoryToNewKeys(legacyCat, mgKeyResolved);
    ck ??= mapped['categoryKey'];
    sk ??= mapped['subCategoryKey'];
  }

  if (mgKeyResolved != null && mgKeyResolved.isNotEmpty) {
    final cats = categoryTree[mgKeyResolved] ?? [];
    ck ??= cats.isNotEmpty ? cats.first : null;

    if (ck != null) {
      final subs = subCategoryTree[ck] ?? [];
      sk ??= subs.isNotEmpty ? subs.first : null;
    }
  }

  if (mgKeyResolved != null) data['mainGroup'] = mgKeyResolved;
  if (ck != null) data['categoryKey'] = ck;
  if (sk != null) data['subCategoryKey'] = sk;

  if (mgKeyResolved != null) {
    data['mainGroupLabel'] = mainCategoryGroups[mgKeyResolved] ?? mgKeyResolved;
  }
  if (ck != null) data['categoryLabel'] = categoryLabels[ck] ?? ck;
  if (sk != null) data['subCategoryLabel'] = subCategoryLabels[sk] ?? sk;

  return data;
}

/// The single source of truth for the items currently rendered by Wardrobe's
/// main Cover Flow. It is deliberately data-only so category/subtype changes
/// can be regression-tested without Firebase or navigation dependencies.
List<Map<String, dynamic>> wardrobeMainCoverFlowItems({
  required List<Map<String, dynamic>> items,
  required String categoryKey,
  required String? subtypeKey,
  required int Function(Map<String, dynamic>, Map<String, dynamic>) compare,
}) {
  final selected =
      items
          .where(
            (item) =>
                ClothingKnowledgeBase.wardrobeDisplayCategoryKey(item) ==
                categoryKey,
          )
          .where(
            (item) =>
                subtypeKey == null ||
                ClothingKnowledgeBase.wardrobeDisplaySubCategoryKey(item) ==
                    subtypeKey,
          )
          .map(Map<String, dynamic>.from)
          .toList()
        ..sort(compare);
  // Fresh Wardrobe opens on Tops → All, but the visual brief prioritizes a
  // real T-shirt as the hero before other top variants such as tank tops.
  if (categoryKey == 'tricka_topy' && subtypeKey == null) {
    final tShirts = selected
        .where(
          (item) =>
              ClothingKnowledgeBase.wardrobeDisplaySubCategoryKey(item) ==
              'tricko',
        )
        .toList();
    final rest = selected
        .where(
          (item) =>
              ClothingKnowledgeBase.wardrobeDisplaySubCategoryKey(item) !=
              'tricko',
        )
        .toList();
    return [...tShirts, ...rest];
  }
  return selected;
}

class WardrobeScreen extends StatefulWidget {
  const WardrobeScreen({Key? key}) : super(key: key);

  @override
  State<WardrobeScreen> createState() => _WardrobeScreenState();
}

class _WardrobeScreenState extends State<WardrobeScreen> {
  final _firestore = FirebaseFirestore.instance;
  final _authUser = FirebaseAuth.instance.currentUser;

  final TextEditingController _searchController = TextEditingController();
  String _searchQuery = '';

  String _sortOption = 'Najnovšie';
  final List<String> _sortOptions = const [
    'Najnovšie',
    'Najstaršie',
    'Značka',
    'Farba',
    'Najčastejšie nosené',
  ];

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  // ---------------------------------------------------------------------------
  // ✅ DELETE helpers
  // ---------------------------------------------------------------------------
  Future<void> _confirmAndDelete(
    BuildContext context,
    Map<String, dynamic> data,
  ) async {
    if (_authUser == null) return;

    final id = data['__id'] as String?;
    if (id == null || id.isEmpty) return;

    final name = (data['name'] as String?)?.trim().isNotEmpty == true
        ? (data['name'] as String)
        : (data['subCategoryLabel'] as String?) ?? 'Tento kúsok';

    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Vymazať oblečenie?'),
        content: Text(
          'Naozaj chceš vymazať „$name“ zo šatníka?\n\nToto sa nedá vrátiť späť.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Zrušiť'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: TextButton.styleFrom(foregroundColor: Colors.redAccent),
            child: const Text('Vymazať'),
          ),
        ],
      ),
    );

    if (ok != true) return;

    try {
      final membership = data['setMembership'];
      final setId = membership is Map
          ? (membership['setId'] ?? '').toString()
          : '';
      if (setId.isNotEmpty) {
        await WardrobeSetRepository().removeMember(setId, id);
      }
      // 1) Delete Firestore document
      await _firestore
          .collection('users')
          .doc(_authUser.uid)
          .collection('wardrobe')
          .doc(id)
          .delete();

      // 2) Best-effort delete Storage files (ak sú to Firebase Storage URL)
      final urls = <String?>[
        data['productImageUrl'] as String?,
        data['cleanImageUrl'] as String?,
        data['cutoutImageUrl'] as String?,
        data['originalImageUrl'] as String?,
        data['imageUrl'] as String?, // legacy
      ];

      for (final u in urls) {
        await _tryDeleteStorageUrl(u);
      }

      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Kúsok bol vymazaný.')));
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Nepodarilo sa vymazať kúsok: $e')),
      );
    }
  }

  Future<void> _tryDeleteStorageUrl(String? url) async {
    final u = url?.trim();
    if (u == null || u.isEmpty) return;

    try {
      final ref = FirebaseStorage.instance.refFromURL(u);
      await ref.delete();
    } catch (_) {
      // ticho ignorujeme: nie je Storage URL, alebo už neexistuje, alebo nemáme práva
    }
  }

  // -----------------------------
  // Helpers – vyhľadávanie (bez diakritiky)
  // -----------------------------
  bool _matchesSearch(Map<String, dynamic> data, String query) {
    return _wardrobeV2MatchesSearch(data, query, _normalizeText);
  }

  String _normalizeText(String input) => _wardrobeNormalizeText(input);

  // -----------------------------
  // Helpers – triedenie
  // -----------------------------
  int _compareDocs(Map<String, dynamic> a, Map<String, dynamic> b) {
    return wardrobeCompareItems(a, b, sortOption: _sortOption);
  }

  void _openShowroomSearch() {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: WardrobeAppearance.of(context).surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      isScrollControlled: true,
      builder: (context) => SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(
            16,
            16,
            16,
            16 + MediaQuery.viewInsetsOf(context).bottom,
          ),
          child: _WardrobeCompactControls(
            searchQuery: _searchQuery,
            sortValue: _sortOption,
            sortOptions: _sortOptions,
            searchController: _searchController,
            onSearchChanged: (value) => setState(() => _searchQuery = value),
            onSortChanged: (value) => setState(() => _sortOption = value),
          ),
        ),
      ),
    );
  }

  // -----------------------------
  // UI
  // -----------------------------
  @override
  Widget build(BuildContext context) {
    if (_authUser == null) {
      return const Scaffold(
        body: Center(
          child: Text('Pre zobrazenie šatníka sa musíte prihlásiť.'),
        ),
      );
    }

    final mainGroupKeys = <String>[
      'oblecenie',
      'obuv',
      'doplnky',
      'sport',
    ].where((k) => mainCategoryGroups.containsKey(k)).toList();

    return DefaultTabController(
      length: mainGroupKeys.length,
      child: Scaffold(
        backgroundColor: WardrobeAppearance.of(context).bottom,
        body: Stack(
          children: [
            const Positioned.fill(child: WardrobeThemeBackdrop(showroom: true)),
            SafeArea(
              child: Column(
                children: [
                  // ✅ glass appbar
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 2, 12, 6),
                    child: _ShowroomHeader(
                      groupKeys: mainGroupKeys,
                      onSearch: _openShowroomSearch,
                    ),
                  ),

                  // ✅ tabs in glass pill
                  Padding(
                    padding: const EdgeInsets.fromLTRB(18, 0, 18, 8),
                    child: _GlassTabs(groupKeys: mainGroupKeys, showroom: true),
                  ),

                  Expanded(
                    child: StreamBuilder<QuerySnapshot>(
                      stream: _firestore
                          .collection('users')
                          .doc(_authUser.uid)
                          .collection('wardrobe')
                          .snapshots(),
                      builder: (context, snapshot) {
                        if (snapshot.connectionState ==
                            ConnectionState.waiting) {
                          return const Center(
                            child: SizedBox(
                              width: 22,
                              height: 22,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            ),
                          );
                        }
                        if (snapshot.hasError) {
                          return Center(
                            child: Text(
                              'Nastala chyba pri načítaní šatníka.',
                              style: TextStyle(
                                color: WardrobeAppearance.of(context).muted,
                              ),
                            ),
                          );
                        }
                        final docs = snapshot.data?.docs ?? const [];
                        // Browsing is read-only. Never issue legacy image
                        // repair calls from a Firestore render callback.
                        return TabBarView(
                          children: mainGroupKeys.map((mainGroupKey) {
                            return _WardrobeTabBody(
                              docs: docs,
                              mainGroupKey: mainGroupKey,
                              sortOption: _sortOption,
                              sortOptions: _sortOptions,
                              searchController: _searchController,
                              searchQuery: _searchQuery,
                              onSearchChanged: (v) =>
                                  setState(() => _searchQuery = v),
                              onSortChanged: (v) =>
                                  setState(() => _sortOption = v),
                              normalizeKeysForDisplay: normalizeKeysForDisplay,
                              matchesSearch: _matchesSearch,
                              compareDocs: _compareDocs,

                              onDeleteItem: (item) =>
                                  _confirmAndDelete(context, item),
                            );
                          }).toList(),
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// ============================================================================
/// Tab body (search + sort + content)
/// ============================================================================
class _WardrobeTabBody extends StatefulWidget {
  final List<QueryDocumentSnapshot> docs;
  final String mainGroupKey;

  final String sortOption;
  final List<String> sortOptions;

  final TextEditingController searchController;
  final String searchQuery;

  final ValueChanged<String> onSearchChanged;
  final ValueChanged<String> onSortChanged;

  final Map<String, dynamic> Function(Map<String, dynamic> raw)
  normalizeKeysForDisplay;
  final bool Function(Map<String, dynamic> data, String query) matchesSearch;
  final int Function(Map<String, dynamic> a, Map<String, dynamic> b)
  compareDocs;

  final void Function(Map<String, dynamic> item) onDeleteItem;

  const _WardrobeTabBody({
    required this.docs,
    required this.mainGroupKey,
    required this.sortOption,
    required this.sortOptions,
    required this.searchController,
    required this.searchQuery,
    required this.onSearchChanged,
    required this.onSortChanged,
    required this.normalizeKeysForDisplay,
    required this.matchesSearch,
    required this.compareDocs,
    required this.onDeleteItem,
  });

  @override
  State<_WardrobeTabBody> createState() => _WardrobeTabBodyState();
}

class _WardrobeTabBodyState extends State<_WardrobeTabBody> {
  String _selectedCategoryKey = '';
  String? _selectedSubCategoryKey;
  bool _showGrid = false;

  void _selectCategory(String categoryKey) {
    setState(() {
      _selectedCategoryKey = categoryKey;
      _selectedSubCategoryKey = null;
    });
  }

  void _openDetail(Map<String, dynamic> data) {
    final id = data['__id'] as String?;
    if (id == null || id.isEmpty) return;
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) =>
            ClothingDetailScreen(clothingItemId: id, clothingItemData: data),
      ),
    );
  }

  Future<void> _showItemActions(Map<String, dynamic> data) async {
    final name = (data['name'] as String?)?.trim().isNotEmpty == true
        ? (data['name'] as String)
        : (data['subCategoryLabel'] as String?) ?? 'Tento kúsok';
    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: WardrobeAppearance.of(context).middle,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 18, 24, 8),
              child: Text(
                name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: WardrobeAppearance.of(context).text,
                  fontWeight: FontWeight.w800,
                  fontSize: 17,
                ),
              ),
            ),
            ListTile(
              leading: Icon(
                Icons.open_in_new,
                color: WardrobeAppearance.of(context).text,
              ),
              title: Text(
                'Otvoriť detail',
                style: TextStyle(color: WardrobeAppearance.of(context).text),
              ),
              onTap: () {
                Navigator.pop(sheetContext);
                _openDetail(data);
              },
            ),
            ListTile(
              leading: const Icon(
                Icons.delete_outline,
                color: Colors.redAccent,
              ),
              title: const Text(
                'Vymazať oblečenie',
                style: TextStyle(color: Colors.redAccent),
              ),
              onTap: () {
                Navigator.pop(sheetContext);
                widget.onDeleteItem(data);
              },
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }

  void _openTools() {
    showModalBottomSheet<void>(
      context: context,
      backgroundColor: WardrobeAppearance.of(context).surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetContext) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: _WardrobeCompactControls(
            searchQuery: widget.searchQuery,
            sortValue: widget.sortOption,
            sortOptions: widget.sortOptions,
            searchController: widget.searchController,
            onSearchChanged: widget.onSearchChanged,
            onSortChanged: widget.onSortChanged,
          ),
        ),
      ),
    );
  }

  String _photoWarmupKey = '';

  void _warmWardrobePhotos(List<Map<String, dynamic>> items) {
    final urls = items
        .map((item) => pickWardrobeCoverFlowImageUrl(item).url?.trim())
        .whereType<String>()
        .where((url) => url.isNotEmpty)
        .toSet()
        .toList();
    final key = urls.join('|');
    if (key == _photoWarmupKey) return;
    _photoWarmupKey = key;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      var index = 0;
      Future<void> worker() async {
        while (mounted && key == _photoWarmupKey && index < urls.length) {
          final url = urls[index++];
          try {
            await prefetchWardrobeDiskImage(url);
          } catch (_) {
            /* retry when shown */
          }
        }
      }

      for (var i = 0; i < 3; i++) {
        unawaited(worker());
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final normalized = <Map<String, dynamic>>[];
    for (final d in widget.docs) {
      final raw = Map<String, dynamic>.from(d.data() as Map);
      final data = widget.normalizeKeysForDisplay(raw);
      data['__id'] = d.id;
      if (!_wardrobeItemBelongsToMainGroup(data, widget.mainGroupKey)) {
        continue;
      }

      if (widget.searchQuery.trim().isNotEmpty &&
          !widget.matchesSearch(data, widget.searchQuery.trim())) {
        continue;
      }

      normalized.add(data);
    }

    normalized.sort((a, b) => widget.compareDocs(a, b));

    final categoryKeys = categoryTree[widget.mainGroupKey] ?? const [];
    final selectedCategory = categoryKeys.contains(_selectedCategoryKey)
        ? _selectedCategoryKey
        : (categoryKeys.isEmpty ? '' : categoryKeys.first);
    final subtypeKeys = subCategoryTree[selectedCategory] ?? const [];
    final selectedSubtype = subtypeKeys.contains(_selectedSubCategoryKey)
        ? _selectedSubCategoryKey
        : null;
    final filteredItems = wardrobeMainCoverFlowItems(
      items: normalized,
      categoryKey: selectedCategory,
      subtypeKey: selectedSubtype,
      compare: widget.compareDocs,
    );
    _warmWardrobePhotos([...filteredItems, ...normalized]);
    final resetKey = [
      widget.mainGroupKey,
      selectedCategory,
      selectedSubtype ?? 'all',
      widget.searchQuery,
      widget.sortOption,
      filteredItems.map((item) => item['__id']).join(','),
    ].join('|');

    final glassFooter = !_showGrid && filteredItems.isNotEmpty;
    return Column(
      children: [
        _WardrobeCategoryRail(
          categoryKeys: categoryKeys,
          selectedCategoryKey: selectedCategory,
          onSelected: _selectCategory,
        ),
        Expanded(
          child: _showGrid
              ? _WardrobeCategoryGrid(
                  items: filteredItems,
                  onOpen: _openDetail,
                  onDelete: widget.onDeleteItem,
                )
              : WardrobeArcCoverFlow(
                  key: ValueKey('main-wardrobe-cover-flow-$resetKey'),
                  resetKey: resetKey,
                  extendGlassToFooter: glassFooter,
                  items: filteredItems
                      .map((data) {
                        final image = pickWardrobeCoverFlowImageUrl(data);
                        final title =
                            (data['name'] as String?)?.trim().isNotEmpty == true
                            ? data['name'] as String
                            : (data['subCategoryLabel'] as String?) ??
                                  'Neznámy kúsok';
                        return WardrobeArcCoverFlowItem(
                          id: (data['__id'] as String?) ?? title,
                          title: title,
                          subtitle:
                              ClothingKnowledgeBase.wardrobeDisplayCategoryLabel(
                                data,
                              ),
                          imageUrl: image.url,
                          catalogFailed: wardrobeItemCatalogPhotoFailed(data),
                          preparingCatalog: wardrobeItemHasActiveProcessing(
                            data,
                          ),
                          usesTransparentCutout: image.isTransparentCutout,
                          onOpen: () => _openDetail(data),
                          onLongPress: () => _showItemActions(data),
                        );
                      })
                      .toList(growable: false),
                ),
        ),
        _WardrobeSubtypeBar(
          subtypeKeys: subtypeKeys,
          selectedSubtypeKey: selectedSubtype,
          count: filteredItems.length,
          showGrid: _showGrid,
          onGlass: glassFooter,
          onSubtypeSelected: (subtype) {
            setState(() => _selectedSubCategoryKey = subtype);
          },
          onToggleGrid: () => setState(() => _showGrid = !_showGrid),
          onOpenTools: _openTools,
        ),
      ],
    );
  }
}

class _WardrobeCategoryRail extends StatelessWidget {
  final List<String> categoryKeys;
  final String selectedCategoryKey;
  final ValueChanged<String> onSelected;

  const _WardrobeCategoryRail({
    required this.categoryKeys,
    required this.selectedCategoryKey,
    required this.onSelected,
  });

  ShowroomGlyph _iconFor(String key) => switch (key) {
    'tricka_topy' => ShowroomGlyph.tee,
    'kosele' => ShowroomGlyph.shirt,
    'mikiny' => ShowroomGlyph.hoodie,
    'svetre' => ShowroomGlyph.sweater,
    'bundy_kabaty' => ShowroomGlyph.coat,
    'nohavice_rifle' => ShowroomGlyph.trousers,
    'sortky_sukne' || 'plavky' => ShowroomGlyph.shorts,
    'saty_overaly' => ShowroomGlyph.dress,
    'tenisky' ||
    'elegantna_obuv' ||
    'cizmy' ||
    'letna_obuv' ||
    'sport_obuv_doplnky' => ShowroomGlyph.shoe,
    'dopl_hlava' => ShowroomGlyph.cap,
    'dopl_saly_rukavice' => ShowroomGlyph.scarf,
    'dopl_tasky' || 'dopl_ostatne' => ShowroomGlyph.bag,
    _ => ShowroomGlyph.hanger,
  };

  String _shortLabel(String key) => switch (key) {
    'tricka_topy' => 'Tričká',
    'bundy_kabaty' => 'Bundy',
    'sortky_sukne' => 'Šortky / sukne',
    'saty_overaly' => 'Šaty / overaly',
    'elegantna_obuv' => 'Elegantná',
    'letna_obuv' => 'Letná',
    'sport_obuv_doplnky' || 'sport_oblecenie' => 'Šport',
    'dopl_hlava' => 'Pokrývky',
    'dopl_saly_rukavice' => 'Šály / rukavice',
    'dopl_tasky' => 'Tašky',
    'dopl_ostatne' => 'Ostatné',
    _ => categoryLabels[key] ?? key,
  };

  @override
  Widget build(BuildContext context) {
    final palette = WardrobeAppearance.of(context);
    final width = ((MediaQuery.sizeOf(context).width - 24 - 5 * 4) / 6)
        .clamp(48.0, 76.0)
        .toDouble();
    return SizedBox(
      height: 72,
      child: ListView.separated(
        padding: const EdgeInsets.fromLTRB(12, 2, 12, 4),
        scrollDirection: Axis.horizontal,
        itemCount: categoryKeys.length,
        separatorBuilder: (_, _) => const SizedBox(width: 4),
        itemBuilder: (context, index) {
          final categoryKey = categoryKeys[index];
          final selected = categoryKey == selectedCategoryKey;
          return Semantics(
            button: true,
            selected: selected,
            label: categoryLabels[categoryKey] ?? categoryKey,
            child: InkWell(
              borderRadius: BorderRadius.circular(11),
              onTap: () => onSelected(categoryKey),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 180),
                curve: Curves.easeOut,
                width: width,
                padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
                decoration: BoxDecoration(
                  color: selected
                      ? Color.lerp(palette.surface, palette.spotlight, .23)
                      : Colors.transparent,
                  borderRadius: BorderRadius.circular(11),
                  border: Border.all(
                    color: selected
                        ? palette.accent.withValues(alpha: .64)
                        : Colors.transparent,
                    width: .8,
                  ),
                ),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    ShowroomIcon(
                      _iconFor(categoryKey),
                      color: palette.text,
                      size: 26,
                    ),
                    const SizedBox(height: 6),
                    FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Text(
                        _shortLabel(categoryKey),
                        maxLines: 1,
                        softWrap: false,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: selected ? palette.text : palette.muted,
                          fontFamily: 'serif',
                          fontSize: 10.5,
                          height: 1.1,
                          fontWeight: selected
                              ? FontWeight.w700
                              : FontWeight.w500,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _WardrobeSubtypeBar extends StatelessWidget {
  final List<String> subtypeKeys;
  final String? selectedSubtypeKey;
  final int count;
  final bool showGrid;
  final bool onGlass;
  final ValueChanged<String?> onSubtypeSelected;
  final VoidCallback onToggleGrid;
  final VoidCallback onOpenTools;

  const _WardrobeSubtypeBar({
    required this.subtypeKeys,
    required this.selectedSubtypeKey,
    required this.count,
    required this.showGrid,
    required this.onGlass,
    required this.onSubtypeSelected,
    required this.onToggleGrid,
    required this.onOpenTools,
  });

  Widget _chip(BuildContext context, String label, String? subtypeKey) {
    final selected = selectedSubtypeKey == subtypeKey;
    final appearance = WardrobeAppearance.of(context);
    final ink = onGlass ? WardrobeGlassStagePainter.ink : appearance.ink;
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: InkWell(
        borderRadius: BorderRadius.circular(999),
        onTap: () => onSubtypeSelected(subtypeKey),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 10),
          decoration: BoxDecoration(
            color: selected
                ? (onGlass
                      ? Color.lerp(
                          WardrobeGlassStagePainter.floorFrontColor(appearance),
                          appearance.spotlight,
                          .33,
                        )
                      : appearance.fillAccent)
                : (onGlass ? Colors.white38 : ink.withOpacity(0.055)),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(
              color: selected
                  ? (onGlass
                        ? appearance.accent.withValues(alpha: .64)
                        : appearance.fillAccent)
                  : ink.withOpacity(0.12),
            ),
          ),
          child: Text(
            label,
            style: TextStyle(
              color: selected
                  ? (onGlass ? ink : Colors.black)
                  : (onGlass ? ink : appearance.muted),
              fontWeight: FontWeight.w800,
              fontSize: 12.5,
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final appearance = WardrobeAppearance.of(context);
    final ink = onGlass ? WardrobeGlassStagePainter.ink : appearance.text;
    final muted = onGlass
        ? WardrobeGlassStagePainter.mutedInk
        : appearance.muted;
    final controls = Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
      child: Column(
        children: [
          SizedBox(
            height: 44,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                _chip(context, 'Všetko', null),
                for (final subtypeKey in subtypeKeys)
                  _chip(
                    context,
                    subCategoryLabels[subtypeKey] ?? subtypeKey,
                    subtypeKey,
                  ),
              ],
            ),
          ),
          const SizedBox(height: 4),
          Row(
            children: [
              IconButton(
                tooltip: 'Hľadať a triediť',
                onPressed: onOpenTools,
                icon: ShowroomIcon(ShowroomGlyph.filters, color: muted),
              ),
              const Spacer(),
              Text(
                '$count ${count == 1 ? 'ks' : 'ks'}',
                style: TextStyle(
                  color: ink,
                  fontWeight: FontWeight.w800,
                  fontSize: 16,
                ),
              ),
              const SizedBox(width: 12),
              IconButton(
                tooltip: showGrid ? 'Zobraziť Cover Flow' : 'Zobraziť mriežku',
                onPressed: onToggleGrid,
                icon: Icon(
                  showGrid ? Icons.view_carousel_outlined : Icons.grid_view,
                  color: onGlass ? ink : appearance.accent,
                ),
              ),
            ],
          ),
        ],
      ),
    );
    if (!onGlass) return controls;
    final glass = WardrobeGlassStagePainter.floorFrontColor(appearance);
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [glass, Color.lerp(glass, appearance.spotlight, .18)!],
        ),
        border: Border(
          bottom: BorderSide(
            color: Colors.white.withValues(alpha: .75),
            width: 1.5,
          ),
        ),
      ),
      child: controls,
    );
  }
}

class _WardrobeCategoryGrid extends StatelessWidget {
  final List<Map<String, dynamic>> items;
  final ValueChanged<Map<String, dynamic>> onOpen;
  final ValueChanged<Map<String, dynamic>> onDelete;

  const _WardrobeCategoryGrid({
    required this.items,
    required this.onOpen,
    required this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    if (items.isEmpty) {
      return Center(
        child: Text(
          'V tejto kategórii zatiaľ nič nemáš.',
          style: TextStyle(color: WardrobeAppearance.of(context).muted),
        ),
      );
    }
    return GridView.builder(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 2,
        crossAxisSpacing: 12,
        mainAxisSpacing: 12,
        childAspectRatio: 0.78,
      ),
      itemCount: items.length,
      itemBuilder: (context, index) {
        final data = items[index];
        final processing = data['processing'];
        final cutoutStatus = processing is Map
            ? (processing['cutout'] ?? '').toString()
            : '';
        final productStatus = processing is Map
            ? (processing['product'] ?? '').toString()
            : '';
        final inProgress =
            wardrobeItemHasActiveProcessing(data) ||
            cutoutStatus == 'queued' ||
            cutoutStatus == 'running' ||
            productStatus == 'queued' ||
            productStatus == 'running' ||
            wardrobeItemShowsImageProcessingBadge(data);
        final title = (data['name'] as String?)?.trim().isNotEmpty == true
            ? data['name'] as String
            : (data['subCategoryLabel'] as String?) ?? 'Neznámy kúsok';
        return _WardrobeTileGlass(
          data: data,
          title: title,
          subtitle: ClothingKnowledgeBase.wardrobeDisplayCategoryLabel(data),
          showSpinner: inProgress,
          showError:
              !inProgress &&
              (cutoutStatus == 'error' || productStatus == 'error'),
          onDelete: () => onDelete(data),
          onOpenDetail: () => onOpen(data),
        );
      },
    );
  }
}

/// ============================================================================
/// GLASS UI pieces
/// ============================================================================
class _ShowroomHeader extends StatelessWidget {
  const _ShowroomHeader({required this.groupKeys, required this.onSearch});

  final List<String> groupKeys;
  final VoidCallback onSearch;

  @override
  Widget build(BuildContext context) {
    final palette = WardrobeAppearance.of(context);
    return Column(
      children: [
        Row(
          children: [
            PopupMenuButton<int>(
              tooltip: 'Kategórie šatníka',
              color: palette.surface,
              icon: ShowroomIcon(
                ShowroomGlyph.menu,
                color: palette.text,
                size: 21,
              ),
              onSelected: (index) =>
                  DefaultTabController.of(context).animateTo(index),
              itemBuilder: (context) => [
                for (var index = 0; index < groupKeys.length; index++)
                  PopupMenuItem(
                    value: index,
                    child: Text(
                      mainCategoryGroups[groupKeys[index]] ?? groupKeys[index],
                      style: TextStyle(color: palette.text),
                    ),
                  ),
              ],
            ),
            Expanded(
              child: Text(
                'OUTFIT OF THE DAY',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: palette.text,
                  fontFamily: 'serif',
                  fontWeight: FontWeight.w600,
                  fontSize: 11,
                  letterSpacing: 2.8,
                ),
              ),
            ),
            IconButton(
              tooltip: 'Hľadať v šatníku',
              onPressed: onSearch,
              icon: ShowroomIcon(
                ShowroomGlyph.search,
                color: palette.text,
                size: 21,
              ),
            ),
          ],
        ),
        Text(
          'Môj šatník',
          textAlign: TextAlign.center,
          style: TextStyle(
            color: palette.text,
            fontFamily: 'serif',
            fontSize: 37,
            height: 1.08,
            letterSpacing: -.9,
            fontWeight: FontWeight.w600,
          ),
        ),
        const SizedBox(height: 8),
      ],
    );
  }
}

class _GlassTabs extends StatelessWidget {
  final List<String> groupKeys;
  final bool showroom;
  const _GlassTabs({required this.groupKeys, this.showroom = false});

  IconData _iconFor(String key) {
    switch (key) {
      case 'obuv':
        return Icons.directions_run_outlined;
      case 'doplnky':
        return Icons.style_outlined;
      default:
        return Icons.checkroom_outlined;
    }
  }

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(999),
      child: Container(
        decoration: BoxDecoration(
          color: showroom
              ? Colors.transparent
              : WardrobeAppearance.of(context).panel,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(
            color: showroom
                ? WardrobeAppearance.of(context).accent.withValues(alpha: .64)
                : WardrobeAppearance.of(context).ink.withOpacity(0.10),
          ),
        ),
        child: TabBar(
          isScrollable: false,
          indicator: BoxDecoration(
            color: WardrobeAppearance.of(context).accent.withOpacity(0.18),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: WardrobeAppearance.of(context).accent),
          ),
          labelColor: WardrobeAppearance.of(context).accent,
          unselectedLabelColor: WardrobeAppearance.of(context).muted,
          labelStyle: const TextStyle(
            fontWeight: FontWeight.w800,
            fontSize: 12,
          ),
          unselectedLabelStyle: const TextStyle(
            fontWeight: FontWeight.w700,
            fontSize: 12,
          ),
          dividerColor: Colors.transparent,
          overlayColor: const WidgetStatePropertyAll(Colors.transparent),
          tabs: groupKeys
              .map(
                (key) => Tab(
                  height: showroom ? 38 : 54,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (!showroom) ...[
                        Icon(_iconFor(key), size: 22),
                        const SizedBox(width: 7),
                      ],
                      Text(mainCategoryGroups[key] ?? key),
                    ],
                  ),
                ),
              )
              .toList(),
        ),
      ),
    );
  }
}

class _GlassSearchAndSort extends StatelessWidget {
  final TextEditingController controller;
  final String hint;

  final String sortValue;
  final List<String> sortOptions;
  final ValueChanged<String> onSearchChanged;
  final ValueChanged<String> onSortChanged;

  const _GlassSearchAndSort({
    required this.controller,
    required this.hint,
    required this.sortValue,
    required this.sortOptions,
    required this.onSearchChanged,
    required this.onSortChanged,
  });

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: BorderRadius.circular(18),
      child: Container(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        decoration: BoxDecoration(
          color: WardrobeAppearance.of(context).ink.withOpacity(0.06),
          borderRadius: BorderRadius.circular(18),
          border: Border.all(
            color: WardrobeAppearance.of(context).ink.withOpacity(0.10),
          ),
        ),
        child: Column(
          children: [
            TextField(
              controller: controller,
              style: TextStyle(color: WardrobeAppearance.of(context).text),
              cursorColor: WardrobeAppearance.of(context).muted,
              decoration: InputDecoration(
                prefixIcon: Icon(
                  Icons.search,
                  color: WardrobeAppearance.of(context).muted,
                ),
                hintText: hint,
                hintStyle: TextStyle(
                  color: WardrobeAppearance.of(context).faint,
                ),
                filled: true,
                fillColor: WardrobeAppearance.of(context).panel,
                contentPadding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 12,
                ),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(999),
                  borderSide: BorderSide.none,
                ),
              ),
              onChanged: onSearchChanged,
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Icon(
                  Icons.sort,
                  color: WardrobeAppearance.of(context).muted,
                  size: 18,
                ),
                const SizedBox(width: 8),
                Text(
                  'Triediť:',
                  style: TextStyle(
                    color: WardrobeAppearance.of(context).muted,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const Spacer(),
                _GlassDropdown(
                  value: sortValue,
                  items: sortOptions,
                  onChanged: onSortChanged,
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _GlassDropdown extends StatelessWidget {
  final String value;
  final List<String> items;
  final ValueChanged<String> onChanged;

  const _GlassDropdown({
    required this.value,
    required this.items,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: Colors.transparent,
        border: Border.all(
          color: WardrobeAppearance.of(context).ink.withOpacity(0.10),
        ),
        borderRadius: BorderRadius.circular(999),
      ),
      child: DropdownButtonHideUnderline(
        child: DropdownButton<String>(
          value: value,
          dropdownColor: WardrobeAppearance.of(context).surface,
          iconEnabledColor: WardrobeAppearance.of(context).muted,
          style: TextStyle(
            color: WardrobeAppearance.of(context).text,
            fontWeight: FontWeight.w700,
          ),
          items: items.map((opt) {
            return DropdownMenuItem<String>(value: opt, child: Text(opt));
          }).toList(),
          onChanged: (v) {
            if (v == null) return;
            onChanged(v);
          },
        ),
      ),
    );
  }
}

/// ============================================================================
/// CATEGORY SECTION (glass) + preview HORIZONTAL (3 vedľa seba)
/// ============================================================================
class _CategorySectionGlass extends StatelessWidget {
  final String title;
  final List<Map<String, dynamic>> items;
  final VoidCallback onOpenAll;
  final void Function(Map<String, dynamic> item) onDeleteItem;

  const _CategorySectionGlass({
    required this.title,
    required this.items,
    required this.onOpenAll,
    required this.onDeleteItem,
  });

  String _statusFromProcessing(Map<String, dynamic> data, String key) {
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

  bool _isUrlFilled(String? s) => s != null && s.trim().isNotEmpty;

  @override
  Widget build(BuildContext context) {
    // koľko zobrazíme v preview (scroll do strany)
    final preview = items.take(kWardrobeCategoryPreviewTileCount).toList();

    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(22),
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: WardrobeAppearance.of(context).border),
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                WardrobeAppearance.of(context).ink.withOpacity(0.07),
                WardrobeAppearance.of(context).ink.withOpacity(0.03),
              ],
            ),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withOpacity(0.40),
                blurRadius: 20,
                offset: const Offset(0, 10),
              ),
            ],
          ),

          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      title,
                      style: TextStyle(
                        color: WardrobeAppearance.of(context).accent,
                        fontSize: 15.5,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  TextButton(
                    onPressed: onOpenAll,
                    child: Text(
                      'Zobraziť všetko (${items.length})',
                      style: TextStyle(
                        color: WardrobeAppearance.of(
                          context,
                        ).accent.withOpacity(0.88),
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),

              // ✅ 3 vedľa seba + horizontal scroll
              LayoutBuilder(
                builder: (context, c) {
                  // aby vyšli 3 tiles vedľa seba s medzerami
                  const gap = 12.0;
                  final available = c.maxWidth;
                  final tileWidth =
                      (available - gap * 2) / 3; // 3 tiles => 2 medzery
                  final tileHeight =
                      tileWidth / 0.92; // približne rovnaký pomer ako v gride

                  return SizedBox(
                    height: tileHeight,
                    child: ListView.separated(
                      scrollDirection: Axis.horizontal,
                      itemCount: preview.length,
                      separatorBuilder: (_, __) => const SizedBox(width: gap),
                      itemBuilder: (context, index) {
                        final data = preview[index];

                        // Spinner logic
                        final cutoutStatus = _statusFromProcessing(
                          data,
                          'cutout',
                        );
                        final productStatus = _statusFromProcessing(
                          data,
                          'product',
                        );

                        final String? cleanImage =
                            data['cleanImageUrl'] as String?;
                        final String? cutoutImage =
                            data['cutoutImageUrl'] as String?;
                        final String? productImage =
                            data['productImageUrl'] as String?;

                        final bool hasCutoutOrClean =
                            _isUrlFilled(cleanImage) ||
                            _isUrlFilled(cutoutImage);
                        final bool hasProduct = _isUrlFilled(productImage);

                        final bool cutoutInProgress =
                            !hasCutoutOrClean &&
                            (cutoutStatus == 'queued' ||
                                cutoutStatus == 'running');

                        final bool productInProgress =
                            hasCutoutOrClean &&
                            !hasProduct &&
                            (productStatus == 'queued' ||
                                productStatus == 'running');

                        final bool showSpinner =
                            cutoutInProgress ||
                            productInProgress ||
                            wardrobeItemShowsImageProcessingBadge(data);
                        final bool showError =
                            (!showSpinner) &&
                            (cutoutStatus == 'error' ||
                                productStatus == 'error');

                        final name =
                            (data['name'] as String?)?.trim().isNotEmpty == true
                            ? data['name'] as String
                            : (data['subCategoryLabel'] as String?) ??
                                  'Neznámy kúsok';

                        final subline =
                            ClothingKnowledgeBase.wardrobeDisplayCategoryLabel(
                              data,
                            );

                        return SizedBox(
                          width: tileWidth,
                          child: _WardrobeTileGlass(
                            data: data,
                            title: name,
                            subtitle: subline,
                            showSpinner: showSpinner,
                            showError: showError,
                            onDelete: () => onDeleteItem(data),
                            onOpenDetail: () {
                              final id = data['__id'] as String?;
                              if (id == null) return;

                              Navigator.push(
                                context,
                                MaterialPageRoute(
                                  builder: (_) => ClothingDetailScreen(
                                    clothingItemId: id,
                                    clothingItemData: data,
                                  ),
                                ),
                              );
                            },
                          ),
                        );
                      },
                    ),
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// ============================================================================
/// Glass tile card used both in preview and category screen
/// ============================================================================
class _WardrobeTileGlass extends StatelessWidget {
  final Map<String, dynamic> data;
  final String title;
  final String subtitle;
  final bool showSpinner;
  final bool showError;
  final VoidCallback onDelete;
  final VoidCallback onOpenDetail;

  const _WardrobeTileGlass({
    required this.data,
    required this.title,
    required this.subtitle,
    required this.showSpinner,
    required this.showError,
    required this.onDelete,
    required this.onOpenDetail,
  });

  Widget _topLeftSpinner() {
    return const Positioned(
      top: 10,
      left: 10,
      child: WardrobeProcessingSpinner(),
    );
  }

  Widget _topRightDeleteButton() {
    return Positioned(
      top: 6,
      right: 6,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onDelete,
        child: Container(
          padding: const EdgeInsets.all(7),
          decoration: BoxDecoration(
            color: Colors.black.withOpacity(0.30),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: Colors.white10),
          ),
          child: const Icon(
            Icons.delete_outline,
            size: 16,
            color: Colors.white,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    debugLogWardrobeCardImage(data);
    final imageUrl = getBestWardrobeImageUrl(data);
    final membership = data['setMembership'];
    final setId = membership is Map
        ? (membership['setId'] ?? '').toString()
        : '';
    final pendingSet = data['pendingSetDraft'] is Map;
    final setColor = setId.isEmpty
        ? null
        : WardrobeSetPresentationV2.borderColor(setId);

    return InkWell(
      onTap: onOpenDetail,
      borderRadius: BorderRadius.circular(18),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(18),
        child: Container(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [
                WardrobeAppearance.of(context).ink.withOpacity(0.12),
                WardrobeAppearance.of(context).ink.withOpacity(0.04),
              ],
            ),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: setColor ?? WardrobeAppearance.of(context).border,
              width: setColor == null ? 1 : 3,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: ClipRRect(
                  borderRadius: const BorderRadius.vertical(
                    top: Radius.circular(18),
                  ),
                  child: Stack(
                    children: [
                      Positioned.fill(
                        child: wardrobeItemImage(
                          data: data,
                          imageUrl: imageUrl,
                          showSpinner: showSpinner,
                          cacheWidth: kWardrobeTileImageCacheWidth,
                        ),
                      ),
                      if (showSpinner) _topLeftSpinner(),
                      _topRightDeleteButton(),
                      if (setId.isNotEmpty)
                        Positioned(
                          left: 8,
                          bottom: 8,
                          child: Tooltip(
                            message: 'Súčasť setu',
                            child: CircleAvatar(
                              radius: 14,
                              backgroundColor: setColor,
                              child: Icon(
                                WardrobeSetPresentationV2.icon(setId),
                                size: 16,
                                color: Colors.black,
                              ),
                            ),
                          ),
                        ),
                      if (pendingSet)
                        const Positioned(
                          left: 8,
                          top: 8,
                          child: Tooltip(
                            message: 'Nedokončený set',
                            child: Icon(
                              Icons.help_outline,
                              color: Colors.amber,
                            ),
                          ),
                        ),
                      if (showError)
                        const Positioned(
                          bottom: 8,
                          right: 8,
                          child: Icon(
                            Icons.error_outline,
                            size: 16,
                            color: Colors.redAccent,
                          ),
                        ),
                      Positioned(
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: 60,
                        child: IgnorePointer(
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.topCenter,
                                end: Alignment.bottomCenter,
                                colors: [
                                  Colors.transparent,
                                  Colors.black.withOpacity(0.55),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(9, 8, 9, 3),
                child: Text(
                  title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: WardrobeAppearance.of(context).text,
                    fontWeight: FontWeight.w800,
                    fontSize: 12.5,
                  ),
                ),
              ),
              if (subtitle.trim().isNotEmpty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(9, 0, 9, 8),
                  child: Text(
                    subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: WardrobeAppearance.of(context).muted,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                )
              else
                const SizedBox(height: 8),
            ],
          ),
        ),
      ),
    );
  }
}

/// ============================================================================
/// Screen: všetky kúsky v jednej kategórii (podkategórie + filtre)
/// ============================================================================
class WardrobeCategoryScreen extends StatefulWidget {
  final String mainGroupKey;
  final String categoryKey;

  /// Kept as an explicit screen option for safe UI rollback; normal navigation
  /// always uses the spatial Cover Flow default.
  final bool useArcCoverFlow;

  const WardrobeCategoryScreen({
    Key? key,
    required this.mainGroupKey,
    required this.categoryKey,
    this.useArcCoverFlow = true,
  }) : super(key: key);

  @override
  State<WardrobeCategoryScreen> createState() => _WardrobeCategoryScreenState();
}

class _WardrobeCategoryScreenState extends State<WardrobeCategoryScreen> {
  final _firestore = FirebaseFirestore.instance;
  final _authUser = FirebaseAuth.instance.currentUser;

  String? _selectedSubKey;

  final TextEditingController _searchController = TextEditingController();
  String _searchQuery = '';

  String _sortOption = 'Najnovšie';
  final List<String> _sortOptions = const [
    'Najnovšie',
    'Najstaršie',
    'Značka',
    'Farba',
    'Najčastejšie nosené',
  ];

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _confirmAndDelete(
    BuildContext context,
    Map<String, dynamic> data,
  ) async {
    if (_authUser == null) return;

    final id = data['__id'] as String?;
    if (id == null || id.isEmpty) return;

    final name = (data['name'] as String?)?.trim().isNotEmpty == true
        ? (data['name'] as String)
        : (data['subCategoryLabel'] as String?) ?? 'Tento kúsok';

    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Vymazať oblečenie?'),
        content: Text(
          'Naozaj chceš vymazať „$name“ zo šatníka?\n\nToto sa nedá vrátiť späť.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Zrušiť'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: TextButton.styleFrom(foregroundColor: Colors.redAccent),
            child: const Text('Vymazať'),
          ),
        ],
      ),
    );

    if (ok != true) return;

    try {
      final membership = data['setMembership'];
      final setId = membership is Map
          ? (membership['setId'] ?? '').toString()
          : '';
      if (setId.isNotEmpty) {
        await WardrobeSetRepository().removeMember(setId, id);
      }
      await _firestore
          .collection('users')
          .doc(_authUser.uid)
          .collection('wardrobe')
          .doc(id)
          .delete();

      final urls = <String?>[
        data['productImageUrl'] as String?,
        data['cleanImageUrl'] as String?,
        data['cutoutImageUrl'] as String?,
        data['originalImageUrl'] as String?,
        data['imageUrl'] as String?,
      ];
      for (final u in urls) {
        await _tryDeleteStorageUrl(u);
      }

      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Kúsok bol vymazaný.')));
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Nepodarilo sa vymazať kúsok: $e')),
      );
    }
  }

  Future<void> _tryDeleteStorageUrl(String? url) async {
    final u = url?.trim();
    if (u == null || u.isEmpty) return;

    try {
      final ref = FirebaseStorage.instance.refFromURL(u);
      await ref.delete();
    } catch (_) {}
  }

  String _normalizeText(String input) => _wardrobeNormalizeText(input);

  bool _matchesSearch(Map<String, dynamic> data, String query) {
    return _wardrobeV2MatchesSearch(data, query, _normalizeText);
  }

  int _compareDocs(Map<String, dynamic> a, Map<String, dynamic> b) {
    return wardrobeCompareItems(a, b, sortOption: _sortOption);
  }

  String _statusFromProcessing(Map<String, dynamic> data, String key) {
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

  bool _isUrlFilled(String? s) => s != null && s.trim().isNotEmpty;

  void _openDetail(Map<String, dynamic> data) {
    final id = data['__id'] as String?;
    if (id == null || id.isEmpty) return;

    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) =>
            ClothingDetailScreen(clothingItemId: id, clothingItemData: data),
      ),
    );
  }

  Future<void> _showCoverFlowActions(Map<String, dynamic> data) async {
    final name = (data['name'] as String?)?.trim().isNotEmpty == true
        ? (data['name'] as String)
        : (data['subCategoryLabel'] as String?) ?? 'Tento kúsok';

    await showModalBottomSheet<void>(
      context: context,
      backgroundColor: WardrobeAppearance.of(context).middle,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (sheetContext) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 18, 24, 8),
                child: Text(
                  name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: WardrobeAppearance.of(context).text,
                    fontSize: 17,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              ListTile(
                leading: Icon(
                  Icons.open_in_new,
                  color: WardrobeAppearance.of(context).text,
                ),
                title: Text(
                  'Otvoriť detail',
                  style: TextStyle(color: WardrobeAppearance.of(context).text),
                ),
                onTap: () {
                  Navigator.pop(sheetContext);
                  _openDetail(data);
                },
              ),
              ListTile(
                leading: const Icon(
                  Icons.delete_outline,
                  color: Colors.redAccent,
                ),
                title: const Text(
                  'Vymazať oblečenie',
                  style: TextStyle(color: Colors.redAccent),
                ),
                onTap: () {
                  Navigator.pop(sheetContext);
                  _confirmAndDelete(context, data);
                },
              ),
            ],
          ),
        ),
      ),
    );
  }

  List<Map<String, dynamic>> _itemsForCoverFlow(
    List<Map<String, dynamic>> sortedItems,
  ) {
    // The requested default for Tops is T-shirts first. Filtering always wins,
    // and every other category retains the user's selected sort order.
    if (widget.categoryKey != 'topy' || _selectedSubKey != null) {
      return sortedItems;
    }
    final tShirts = <Map<String, dynamic>>[];
    final rest = <Map<String, dynamic>>[];
    for (final item in sortedItems) {
      if (ClothingKnowledgeBase.wardrobeDisplaySubCategoryKey(item) ==
          'tricko') {
        tShirts.add(item);
      } else {
        rest.add(item);
      }
    }
    return [...tShirts, ...rest];
  }

  @override
  Widget build(BuildContext context) {
    final title = categoryLabels[widget.categoryKey] ?? widget.categoryKey;
    final subKeys = subCategoryTree[widget.categoryKey] ?? [];

    if (_authUser == null) {
      return const Scaffold(
        body: Center(
          child: Text('Pre zobrazenie šatníka sa musíte prihlásiť.'),
        ),
      );
    }

    return Scaffold(
      backgroundColor: WardrobeAppearance.of(context).bottom,
      body: Stack(
        children: [
          const Positioned.fill(child: WardrobeThemeBackdrop()),
          SafeArea(
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                  child: Row(
                    children: [
                      IconButton(
                        onPressed: () => Navigator.pop(context),
                        icon: Icon(
                          Icons.arrow_back,
                          color: WardrobeAppearance.of(context).text,
                        ),
                      ),
                      const SizedBox(width: 4),
                      Expanded(
                        child: Text(
                          title,
                          style: TextStyle(
                            color: WardrobeAppearance.of(context).text,
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                  child: _GlassSearchAndSort(
                    controller: _searchController,
                    hint: 'Hľadať v kategórii…',
                    sortValue: _sortOption,
                    sortOptions: _sortOptions,
                    onSearchChanged: (v) => setState(() => _searchQuery = v),
                    onSortChanged: (v) => setState(() => _sortOption = v),
                  ),
                ),
                if (subKeys.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                    child: _GlassChipsRow(
                      children: [
                        _GlassChoiceChip(
                          label: 'Všetko',
                          selected: _selectedSubKey == null,
                          onTap: () => setState(() => _selectedSubKey = null),
                        ),
                        ...subKeys.map((sk) {
                          final label = subCategoryLabels[sk] ?? sk;
                          return _GlassChoiceChip(
                            label: label,
                            selected: _selectedSubKey == sk,
                            onTap: () => setState(() => _selectedSubKey = sk),
                          );
                        }),
                      ],
                    ),
                  ),
                Expanded(
                  child: StreamBuilder<QuerySnapshot>(
                    stream: _firestore
                        .collection('users')
                        .doc(_authUser.uid)
                        .collection('wardrobe')
                        .snapshots(),
                    builder: (context, snapshot) {
                      if (snapshot.connectionState == ConnectionState.waiting) {
                        return const Center(
                          child: SizedBox(
                            width: 22,
                            height: 22,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          ),
                        );
                      }
                      if (snapshot.hasError) {
                        return Center(
                          child: Text(
                            'Chyba pri načítaní položiek.',
                            style: TextStyle(
                              color: WardrobeAppearance.of(context).muted,
                            ),
                          ),
                        );
                      }

                      final allItems = (snapshot.data?.docs ?? [])
                          .map((d) {
                            final raw = Map<String, dynamic>.from(
                              d.data() as Map,
                            );
                            final data = normalizeKeysForDisplay(raw);
                            data['__id'] = d.id;
                            return data;
                          })
                          .where(
                            (data) => _wardrobeItemBelongsToMainGroup(
                              data,
                              widget.mainGroupKey,
                            ),
                          )
                          .toList();

                      var items = allItems
                          .where(
                            (m) =>
                                ClothingKnowledgeBase.wardrobeDisplayCategoryKey(
                                  m,
                                ) ==
                                widget.categoryKey,
                          )
                          .toList();

                      if (_selectedSubKey != null) {
                        items = items
                            .where(
                              (m) =>
                                  ClothingKnowledgeBase.wardrobeDisplaySubCategoryKey(
                                    m,
                                  ) ==
                                  _selectedSubKey,
                            )
                            .toList();
                      }

                      if (_searchQuery.trim().isNotEmpty) {
                        items = items
                            .where(
                              (m) => _matchesSearch(m, _searchQuery.trim()),
                            )
                            .toList();
                      }

                      items.sort((a, b) => _compareDocs(a, b));

                      if (items.isEmpty) {
                        return Center(
                          child: Text(
                            'V tejto kategórii zatiaľ nič nemáš.',
                            style: TextStyle(
                              color: WardrobeAppearance.of(context).muted,
                            ),
                          ),
                        );
                      }

                      // The same spatial component is the default in every
                      // category; filters, search and sorting remain owned by
                      // this screen. The optional flag is a UI-only rollback.
                      final useCoverFlow = widget.useArcCoverFlow;
                      final coverFlowItems = _itemsForCoverFlow(items);

                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Expanded(
                            child: useCoverFlow
                                ? WardrobeArcCoverFlow(
                                    key: ValueKey(
                                      'wardrobe-cover-flow-${widget.categoryKey}',
                                    ),
                                    resetKey:
                                        '${widget.categoryKey}|${_selectedSubKey ?? 'all'}|$_searchQuery|$_sortOption',
                                    items: coverFlowItems
                                        .map((data) {
                                          final image =
                                              pickWardrobeCoverFlowImageUrl(
                                                data,
                                              );
                                          final name =
                                              (data['name'] as String?)
                                                      ?.trim()
                                                      .isNotEmpty ==
                                                  true
                                              ? data['name'] as String
                                              : (data['subCategoryLabel']
                                                        as String?) ??
                                                    'Neznámy kúsok';
                                          return WardrobeArcCoverFlowItem(
                                            id:
                                                (data['__id'] as String?) ??
                                                name,
                                            title: name,
                                            subtitle:
                                                ClothingKnowledgeBase.wardrobeDisplayCategoryLabel(
                                                  data,
                                                ),
                                            imageUrl: image.url,
                                            catalogFailed:
                                                wardrobeItemCatalogPhotoFailed(
                                                  data,
                                                ),
                                            preparingCatalog:
                                                wardrobeItemHasActiveProcessing(
                                                  data,
                                                ),
                                            usesTransparentCutout:
                                                image.isTransparentCutout,
                                            onOpen: () => _openDetail(data),
                                            onLongPress: () =>
                                                _showCoverFlowActions(data),
                                          );
                                        })
                                        .toList(growable: false),
                                  )
                                : GridView.builder(
                                    padding: const EdgeInsets.fromLTRB(
                                      12,
                                      0,
                                      12,
                                      18,
                                    ),
                                    gridDelegate:
                                        const SliverGridDelegateWithFixedCrossAxisCount(
                                          crossAxisCount: 2,
                                          crossAxisSpacing: 12,
                                          mainAxisSpacing: 12,
                                          childAspectRatio: 0.78,
                                        ),
                                    itemCount: items.length,
                                    itemBuilder: (context, index) {
                                      final data = items[index];

                                      final cutoutStatus =
                                          _statusFromProcessing(data, 'cutout');
                                      final productStatus =
                                          _statusFromProcessing(
                                            data,
                                            'product',
                                          );

                                      final String? cleanImage =
                                          data['cleanImageUrl'] as String?;
                                      final String? cutoutImage =
                                          data['cutoutImageUrl'] as String?;
                                      final String? productImage =
                                          data['productImageUrl'] as String?;

                                      final bool hasCutoutOrClean =
                                          _isUrlFilled(cleanImage) ||
                                          _isUrlFilled(cutoutImage);
                                      final bool hasProduct = _isUrlFilled(
                                        productImage,
                                      );

                                      final bool cutoutInProgress =
                                          !hasCutoutOrClean &&
                                          (cutoutStatus == 'queued' ||
                                              cutoutStatus == 'running');

                                      final bool productInProgress =
                                          hasCutoutOrClean &&
                                          !hasProduct &&
                                          (productStatus == 'queued' ||
                                              productStatus == 'running');

                                      final bool showSpinner =
                                          cutoutInProgress ||
                                          productInProgress ||
                                          wardrobeItemShowsImageProcessingBadge(
                                            data,
                                          );
                                      final bool showError =
                                          (!showSpinner) &&
                                          (cutoutStatus == 'error' ||
                                              productStatus == 'error');

                                      final name =
                                          (data['name'] as String?)
                                                  ?.trim()
                                                  .isNotEmpty ==
                                              true
                                          ? data['name'] as String
                                          : (data['subCategoryLabel']
                                                    as String?) ??
                                                'Neznámy kúsok';

                                      final subline =
                                          ClothingKnowledgeBase.wardrobeDisplayCategoryLabel(
                                            data,
                                          );

                                      return _WardrobeTileGlass(
                                        data: data,
                                        title: name,
                                        subtitle: subline,
                                        showSpinner: showSpinner,
                                        showError: showError,
                                        onDelete: () =>
                                            _confirmAndDelete(context, data),
                                        onOpenDetail: () {
                                          final id = data['__id'] as String?;
                                          if (id == null) return;

                                          Navigator.push(
                                            context,
                                            MaterialPageRoute(
                                              builder: (_) =>
                                                  ClothingDetailScreen(
                                                    clothingItemId: id,
                                                    clothingItemData: data,
                                                  ),
                                            ),
                                          );
                                        },
                                      );
                                    },
                                  ),
                          ),
                        ],
                      );
                    },
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// ============================================================================
/// Glass chips row + chip
/// ============================================================================
class _GlassChipsRow extends StatelessWidget {
  final List<Widget> children;
  const _GlassChipsRow({required this.children});

  @override
  Widget build(BuildContext context) {
    final spaced = <Widget>[];
    for (int i = 0; i < children.length; i++) {
      spaced.add(children[i]);
      if (i != children.length - 1) {
        spaced.add(const SizedBox(width: 8));
      }
    }

    return ClipRRect(
      borderRadius: BorderRadius.circular(999),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        decoration: BoxDecoration(
          color: WardrobeAppearance.of(context).ink.withOpacity(0.06),
          border: Border.all(
            color: WardrobeAppearance.of(context).ink.withOpacity(0.10),
          ),
          borderRadius: BorderRadius.circular(999),
        ),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Row(children: spaced),
        ),
      ),
    );
  }
}

class _GlassChoiceChip extends StatelessWidget {
  final String label;
  final bool selected;
  final VoidCallback onTap;

  const _GlassChoiceChip({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(999),
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 160),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(999),
          color: selected
              ? WardrobeAppearance.of(context).fillAccent
              : WardrobeAppearance.of(context).ink.withOpacity(0.06),
          border: Border.all(
            color: selected
                ? WardrobeAppearance.of(context).border
                : WardrobeAppearance.of(context).border,
          ),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: selected
                ? Colors.black
                : WardrobeAppearance.of(context).muted,
            fontSize: 12,
            fontWeight: FontWeight.w800,
          ),
        ),
      ),
    );
  }
}

class _WardrobeCompactControls extends StatelessWidget {
  final String searchQuery;
  final String sortValue;
  final List<String> sortOptions;
  final TextEditingController searchController;
  final ValueChanged<String> onSearchChanged;
  final ValueChanged<String> onSortChanged;

  const _WardrobeCompactControls({
    required this.searchQuery,
    required this.sortValue,
    required this.sortOptions,
    required this.searchController,
    required this.onSearchChanged,
    required this.onSortChanged,
  });

  void _openSearchSheet(BuildContext context) {
    searchController.text = searchQuery;
    searchController.selection = TextSelection.fromPosition(
      TextPosition(offset: searchController.text.length),
    );

    showModalBottomSheet(
      context: context,
      backgroundColor: WardrobeAppearance.of(context).surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      isScrollControlled: true,
      builder: (sheetContext) {
        return Padding(
          padding: EdgeInsets.fromLTRB(
            16,
            14,
            16,
            MediaQuery.of(sheetContext).viewInsets.bottom + 18,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 44,
                height: 4,
                decoration: BoxDecoration(
                  color: WardrobeAppearance.of(context).border,
                  borderRadius: BorderRadius.circular(999),
                ),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: searchController,
                autofocus: true,
                style: TextStyle(color: WardrobeAppearance.of(context).text),
                cursorColor: WardrobeAppearance.of(context).accent,
                decoration: InputDecoration(
                  hintText: 'Hľadať v šatníku...',
                  hintStyle: TextStyle(
                    color: WardrobeAppearance.of(context).faint,
                  ),
                  prefixIcon: Icon(
                    Icons.search,
                    color: WardrobeAppearance.of(context).muted,
                  ),
                  filled: true,
                  fillColor: WardrobeAppearance.of(
                    context,
                  ).ink.withOpacity(0.06),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(16),
                    borderSide: BorderSide.none,
                  ),
                ),
                onChanged: onSearchChanged,
              ),
              const SizedBox(height: 12),
            ],
          ),
        );
      },
    );
  }

  void _openSortSheet(BuildContext context) {
    showModalBottomSheet(
      context: context,
      backgroundColor: WardrobeAppearance.of(context).surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 44,
                  height: 4,
                  decoration: BoxDecoration(
                    color: WardrobeAppearance.of(context).border,
                    borderRadius: BorderRadius.circular(999),
                  ),
                ),
                const SizedBox(height: 14),
                for (final option in sortOptions) ...[
                  ListTile(
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                    tileColor: option == sortValue
                        ? WardrobeAppearance.of(
                            context,
                          ).accent.withOpacity(0.12)
                        : Colors.transparent,
                    title: Text(
                      option,
                      style: TextStyle(
                        color: option == sortValue
                            ? WardrobeAppearance.of(context).accent
                            : WardrobeAppearance.of(context).text,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    onTap: () {
                      onSortChanged(option);
                      Navigator.pop(sheetContext);
                    },
                  ),
                  const SizedBox(height: 6),
                ],
              ],
            ),
          ),
        );
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final label = searchQuery.trim().isEmpty
        ? 'Hľadať v šatníku...'
        : searchQuery.trim();

    return Row(
      children: [
        Expanded(
          child: InkWell(
            borderRadius: BorderRadius.circular(999),
            onTap: () => _openSearchSheet(context),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: WardrobeAppearance.of(context).panel,
                borderRadius: BorderRadius.circular(999),
                border: Border.all(
                  color: WardrobeAppearance.of(context).ink.withOpacity(0.10),
                ),
              ),
              child: Row(
                children: [
                  Icon(
                    Icons.search,
                    color: WardrobeAppearance.of(context).muted,
                    size: 18,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: searchQuery.trim().isEmpty
                            ? WardrobeAppearance.of(context).faint
                            : WardrobeAppearance.of(context).text,
                        fontSize: 13,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
        const SizedBox(width: 10),
        InkWell(
          borderRadius: BorderRadius.circular(999),
          onTap: () => _openSortSheet(context),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: WardrobeAppearance.of(context).panel,
              borderRadius: BorderRadius.circular(999),
              border: Border.all(
                color: WardrobeAppearance.of(context).ink.withOpacity(0.10),
              ),
            ),
            child: Row(
              children: [
                Text(
                  sortValue,
                  style: TextStyle(
                    color: WardrobeAppearance.of(context).text,
                    fontWeight: FontWeight.w700,
                    fontSize: 13,
                  ),
                ),
                const SizedBox(width: 8),
                Icon(
                  Icons.expand_more,
                  color: WardrobeAppearance.of(context).muted,
                  size: 18,
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
