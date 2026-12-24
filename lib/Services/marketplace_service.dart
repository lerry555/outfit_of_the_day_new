import 'dart:async';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import '../models/partner_web_results.dart';

class MarketProduct {
  const MarketProduct({
    required this.id,
    required this.name,
    required this.brand,
    required this.category,
    required this.color,
    required this.colorLabel,
    required this.audience,
    required this.store,
    required this.priceMinor,
    required this.sizes,
    this.publicProduct,
    this.checkedAt,
  });
  final String id, name, brand, category, color, colorLabel, audience, store;
  final int priceMinor;
  final Map<String, String> sizes;
  final PartnerWebProduct? publicProduct;
  final int? checkedAt;
  bool get isPublic => publicProduct != null;

  static MarketProduct? parse(Object? raw) {
    if (raw is! Map ||
        (raw['demo'] != true && raw['publicPreview'] != true) ||
        raw['currency'] != 'EUR' ||
        raw['id'] is! String ||
        raw['priceMinor'] is! num)
      return null;
    final price = raw['priceMinor'] as num;
    if (!price.isFinite || price < 0 || price != price.toInt()) return null;
    String str(String key) => (raw[key] is String ? raw[key] as String : '');
    if (str('id').isEmpty || str('name').isEmpty || str('store').isEmpty)
      return null;
    final publicProduct = raw['publicPreview'] == true && raw['demo'] == false
        ? PartnerWebProduct.parse(raw)
        : null;
    if (raw['demo'] != true &&
        (publicProduct == null ||
            publicProduct.imageUrl == null ||
            raw['checkedAt'] is! num))
      return null;
    final sizes = <String, String>{};
    if (raw['sizes'] is List) {
      for (final entry in (raw['sizes'] as List).take(100)) {
        if (entry is Map &&
            entry['size'] is String &&
            entry['state'] is String) {
          sizes[entry['size'] as String] = entry['state'] as String;
        }
      }
    }
    return MarketProduct(
      id: str('id'),
      name: str('name'),
      brand: str('brand'),
      category: str('category'),
      color: str('color'),
      colorLabel: str('colorLabel'),
      audience: str('audience'),
      store: str('store'),
      priceMinor: price.toInt(),
      sizes: sizes,
      publicProduct: publicProduct,
      checkedAt: (raw['checkedAt'] as num?)?.toInt(),
    );
  }

  static List<MarketProduct> parseList(Object? value) =>
      value is List ? value.map(parse).whereType<MarketProduct>().toList() : [];
}

class MarketplacePage {
  const MarketplacePage({
    required this.items,
    required this.options,
    required this.savedIds,
    required this.total,
    required this.nextOffset,
    required this.cursor,
    this.publicPreview = false,
    this.checkedAt,
    this.sizeUnknownCount = 0,
  });
  final List<MarketProduct> items;
  final Map<String, dynamic> options;
  final Set<String> savedIds;
  final int? total, nextOffset;
  final String cursor;
  final bool publicPreview;
  final int? checkedAt;
  final int sizeUnknownCount;

  factory MarketplacePage.fromMap(Map data) {
    if (data['demo'] != true && data['publicPreview'] != true)
      throw StateError('Neplatný testovací katalóg.');
    return MarketplacePage(
      items: MarketProduct.parseList(data['items']),
      options: data['options'] is Map
          ? Map<String, dynamic>.from(data['options'])
          : {},
      savedIds: MarketplaceService.ids(data['savedIds']),
      total: (data['total'] as num?)?.toInt(),
      nextOffset: (data['nextOffset'] as num?)?.toInt(),
      cursor: data['cursor']?.toString() ?? '',
      publicPreview: data['publicPreview'] == true,
      checkedAt: (data['checkedAt'] as num?)?.toInt(),
      sizeUnknownCount: (data['sizeUnknownCount'] as num?)?.toInt() ?? 0,
    );
  }
}

abstract interface class MarketplaceGateway {
  Future<MarketplacePage> search(Map<String, dynamic> query);
  Future<List<MarketProduct>> saved();
  Future<Set<String>> change(String id, bool save);
}

class MarketplaceService implements MarketplaceGateway {
  MarketplaceService({FirebaseFunctions? functions}) : _functions = functions;
  final FirebaseFunctions? _functions;
  static Set<String> ids(Object? raw) =>
      raw is List ? raw.whereType<String>().toSet() : {};
  Future<Map> _call(Map<String, dynamic> data) async {
    final result =
        await (_functions ?? FirebaseFunctions.instanceFor(region: 'us-east1'))
            .httpsCallable('marketplaceDemoV1')
            .call(data);
    if (result.data is! Map ||
        ((result.data as Map)['demo'] != true &&
            (result.data as Map)['publicPreview'] != true)) {
      throw StateError('Neplatný testovací katalóg.');
    }
    return result.data as Map;
  }

  @override
  Future<MarketplacePage> search(Map<String, dynamic> query) async =>
      MarketplacePage.fromMap(
        await _call({'operation': 'PUBLIC_SEARCH', 'query': query}),
      );
  @override
  Future<List<MarketProduct>> saved() async =>
      MarketProduct.parseList((await _call({'operation': 'SAVED'}))['items']);
  @override
  Future<Set<String>> change(String id, bool save) async => ids(
    (await _call({
      'operation': save ? 'SAVE' : 'REMOVE',
      'id': id,
    }))['savedIds'],
  );
}

/// The demo favorites are kept apart from real product monitoring. They show in
/// the same Wishlist screen, but never enter the price/stock poller.
class MarketplaceFavorites extends ChangeNotifier {
  MarketplaceFavorites({required this.gateway, required this.sessionKey});
  final MarketplaceGateway gateway;
  final String? Function() sessionKey;
  static final MarketplaceFavorites instance = MarketplaceFavorites(
    gateway: MarketplaceService(),
    sessionKey: () {
      try {
        return FirebaseAuth.instance.currentUser?.uid;
      } catch (_) {
        return null;
      }
    },
  );
  String? _owner;
  bool _disposed = false;
  int _revision = 0;
  Set<String> _ids = {};
  List<MarketProduct> _items = [];
  bool loading = false;
  Object? error;
  final Set<String> _busy = {};
  void _changed() {
    if (!_disposed) notifyListeners();
  }

  void _syncOwner() {
    final owner = sessionKey();
    if (owner != _owner) {
      _owner = owner;
      _revision++;
      _ids = {};
      _items = [];
      _busy.clear();
      loading = false;
      error = null;
    }
  }

  bool contains(String id) {
    _syncOwner();
    return _ids.contains(id);
  }

  bool busy(String id) {
    _syncOwner();
    return _busy.contains(id);
  }

  List<MarketProduct> get items {
    _syncOwner();
    return List.unmodifiable(_items);
  }

  bool get available {
    _syncOwner();
    return _owner != null;
  }

  void observePage(Set<String> ids, String? owner, int revision) {
    _syncOwner();
    if (owner != _owner || revision != _revision || _busy.isNotEmpty) return;
    _ids = ids;
    _changed();
  }

  int get revision {
    _syncOwner();
    return _revision;
  }

  Future<void> load() async {
    _syncOwner();
    final owner = _owner;
    if (owner == null || loading || _disposed || _busy.isNotEmpty) return;
    final token = _revision;
    loading = true;
    error = null;
    _changed();
    try {
      final result = await gateway.saved();
      if (_disposed || owner != sessionKey() || token != _revision) return;
      _items = result;
      _ids = result.map((p) => p.id).toSet();
    } catch (e) {
      if (!_disposed && owner == sessionKey() && token == _revision) error = e;
    } finally {
      if (!_disposed && owner == sessionKey() && token == _revision) {
        loading = false;
        _changed();
      }
    }
  }

  Future<void> toggle(MarketProduct product) async {
    _syncOwner();
    final owner = _owner;
    if (owner == null || _disposed || _busy.isNotEmpty) return;
    final save = !_ids.contains(product.id);
    _revision++;
    loading = false;
    _busy.add(product.id);
    _changed();
    try {
      final ids = await gateway.change(product.id, save);
      if (_disposed || owner != sessionKey()) return;
      _ids = ids;
      _items = _items
          .where((p) => p.id != product.id && ids.contains(p.id))
          .toList();
      if (save && ids.contains(product.id)) _items.add(product);
      error = null;
    } finally {
      if (!_disposed && owner == sessionKey()) {
        _busy.remove(product.id);
        _changed();
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
