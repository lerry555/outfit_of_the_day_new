import 'package:flutter/foundation.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_functions/cloud_functions.dart';

import '../models/partner_web_results.dart';

/// Server-confirmed item; neither an unknown size nor stale price can be "met".
class WishlistWebItem {
  const WishlistWebItem({
    required this.itemId,
    required this.url,
    required this.name,
    required this.store,
    this.imageUrl,
    this.priceMinor,
    this.targetPriceMinor,
    this.size,
    this.color,
    this.enabled = false,
    this.priceState = 'off',
    this.sizeState = 'off',
    this.status = 'neutral',
    this.checkedAt,
    this.lastAttemptAt,
    this.highlight = false,
    this.stale = false,
    this.previewOnly = false,
    this.pollingSuspended = false,
    this.knownSizes = const [],
    this.availableSizes = const [],
  });
  final String itemId, url, name, store;
  final String? imageUrl, size, color;
  final int? priceMinor, targetPriceMinor, checkedAt, lastAttemptAt;
  final bool enabled, highlight, stale, previewOnly, pollingSuspended;
  final String priceState, sizeState, status;
  final List<String> knownSizes, availableSizes;

  bool get isStale =>
      stale ||
      pollingSuspended ||
      (checkedAt != null &&
          DateTime.now().millisecondsSinceEpoch - checkedAt! >=
              const Duration(hours: 8).inMilliseconds);
  String get effectiveStatus {
    if (!enabled) return 'neutral';
    final states = [
      if (targetPriceMinor != null) isStale ? 'unknown' : priceState,
      if (size != null) isStale ? 'unknown' : sizeState,
    ];
    if (states.isEmpty) return 'neutral';
    if (states.every((e) => e == 'met')) return 'green';
    if (states.every((e) => e == 'unmet')) return 'red';
    if (states.contains('met') && states.contains('unmet')) return 'amber';
    if (states.contains('met')) return 'amber';
    return 'unknown';
  }

  static WishlistWebItem? parse(Object? raw) {
    if (raw is! Map) return null;
    final id = _string(raw['itemId']);
    final store = PartnerWebLinkPolicy.storeName(raw['store']);
    final url = store == null
        ? null
        : PartnerWebLinkPolicy.productUri(store, raw['url']);
    if (id == null || store == null || url == null) return null;
    final sizes = _strings(raw['availableSizes']);
    return WishlistWebItem(
      itemId: id,
      store: store,
      url: url.toString(),
      name: _string(raw['name']) ?? 'Produkt z obchodu $store',
      imageUrl: PartnerWebLinkPolicy.imageUri(
        store,
        raw['imageUrl'],
      )?.toString(),
      priceMinor: raw['currency'] == 'EUR' ? _minor(raw['priceMinor']) : null,
      targetPriceMinor: _minor(raw['targetPriceMinor']),
      size: _string(raw['size']),
      color: _string(raw['color']),
      enabled: raw['enabled'] == true,
      highlight: raw['highlight'] == true,
      stale: raw['stale'] == true,
      previewOnly: raw['previewOnly'] == true,
      pollingSuspended: raw['pollingSuspended'] == true,
      priceState: _state(raw['priceState']),
      sizeState: _state(raw['sizeState']),
      status: _string(raw['status']) ?? 'unknown',
      checkedAt: _minor(raw['checkedAt']),
      lastAttemptAt: _minor(raw['lastAttemptAt']),
      knownSizes: {..._strings(raw['knownSizes']), ...sizes}.toList(),
      availableSizes: sizes,
    );
  }

  static String? _string(Object? raw) {
    if (raw is! String || raw.trim().isEmpty || raw.length > 200) return null;
    return raw.trim();
  }

  static List<String> _strings(Object? raw) => raw is List
      ? raw.take(100).map(_string).whereType<String>().toSet().toList()
      : const [];
  static int? _minor(Object? raw) =>
      raw is num && raw.isFinite && raw >= 0 ? raw.toInt() : null;
  static String _state(Object? state) =>
      const {'met', 'unmet', 'unknown', 'off'}.contains(state)
      ? state as String
      : 'unknown';
}

String wishlistEuro(int minor) =>
    '${(minor ~/ 100)},${(minor % 100).toString().padLeft(2, '0')} €';

abstract interface class WishlistWebGateway {
  Future<List<WishlistWebItem>> list();
  Future<WishlistWebItem> add(String url, {Map<String, dynamic>? preview});
  Future<WishlistWebItem> update(
    String itemId, {
    required int? targetPriceMinor,
    required String? size,
    required bool enabled,
  });
  Future<void> remove(String itemId);
  Future<WishlistWebItem> refresh(String itemId);
  Future<WishlistWebItem> acknowledge(String itemId);
}

class WishlistWebService implements WishlistWebGateway {
  WishlistWebService({FirebaseFunctions? functions}) : _functions = functions;
  final FirebaseFunctions? _functions;
  Future<Map> _call(
    String operation, [
    Map<String, dynamic> args = const {},
  ]) async {
    final result =
        await (_functions ?? FirebaseFunctions.instanceFor(region: 'us-east1'))
            .httpsCallable('wishlistWebV1')
            .call({'operation': operation, ...args});
    if (result.data is! Map) throw StateError('Neplatná odpoveď wishlistu.');
    return result.data as Map;
  }

  WishlistWebItem _item(Map raw) =>
      WishlistWebItem.parse(raw['item']) ??
      (throw StateError('Produkt sa nepodarilo overiť.'));
  @override
  Future<List<WishlistWebItem>> list() async {
    final result = await _call('LIST');
    final items = result['items'];
    if (items is! List) throw StateError('Wishlist sa nepodarilo načítať.');
    return items
        .map(WishlistWebItem.parse)
        .whereType<WishlistWebItem>()
        .toList();
  }

  @override
  Future<WishlistWebItem> add(
    String url, {
    Map<String, dynamic>? preview,
  }) async => _item(
    await _call('ADD', {'url': url, if (preview != null) 'preview': preview}),
  );
  @override
  Future<WishlistWebItem> update(
    String itemId, {
    required int? targetPriceMinor,
    required String? size,
    required bool enabled,
  }) async => _item(
    await _call('UPDATE', {
      'itemId': itemId,
      'targetPriceMinor': targetPriceMinor,
      'size': size,
      'enabled': enabled,
    }),
  );
  @override
  Future<void> remove(String itemId) async =>
      _call('REMOVE', {'itemId': itemId});
  @override
  Future<WishlistWebItem> refresh(String itemId) async =>
      _item(await _call('REFRESH', {'itemId': itemId}));
  @override
  Future<WishlistWebItem> acknowledge(String itemId) async =>
      _item(await _call('ACKNOWLEDGE', {'itemId': itemId}));
}

String wishlistError(Object e) {
  final text = e is FirebaseFunctionsException
      ? '${e.code} ${e.message} ${e.details}'
      : e.toString();
  if (text.contains('AMBIGUOUS_VARIANT'))
    return 'Vyber konkrétnu farbu produktu v obchode a skopíruj jej odkaz.';
  if (text.contains('UNSUPPORTED') || text.contains('INVALID_URL'))
    return 'Tento odkaz zatiaľ nepodporujeme. Skús konkrétny produkt z Reserved, H&M, Decathlonu alebo Sportisima.';
  if (text.contains('permission-denied') || text.contains('PILOT_DISABLED'))
    return 'Sledovanie produktov je zatiaľ dostupné len v testovacom režime.';
  if (text.contains('unauthenticated')) return 'Pre wishlist sa prihlás.';
  if (text.contains('resource-exhausted') || text.contains('LIMIT'))
    return 'Dosiahol si limit testovacieho wishlistu. Skús to neskôr.';
  return 'Wishlist sa nepodarilo aktualizovať. Skús to znova.';
}

/// Shared cache for the bottom tab, deep-links and all chat cards. Auth scoped.
/// Server response is authoritative; a local heart cannot imply successful save.
class WishlistWebController extends ChangeNotifier {
  WishlistWebController({
    required this.gateway,
    required String? Function() sessionKey,
  }) : _sessionKey = sessionKey;
  static final WishlistWebController instance = WishlistWebController(
    gateway: WishlistWebService(),
    sessionKey: () {
      try {
        return FirebaseAuth.instance.currentUser?.uid;
      } catch (_) {
        return null;
      }
    },
  );
  final WishlistWebGateway gateway;
  final String? Function() _sessionKey;
  String? _owner;
  List<WishlistWebItem> _items = [];
  Set<String> _busy = {};
  bool _loaded = false, _loading = false;
  int _revision = 0, _generation = 0;
  Object? error;
  List<WishlistWebItem> get items => _owner == _sessionKey() && _owner != null
      ? List.unmodifiable(_items)
      : const [];
  bool get loading => _loading;
  bool get loaded => _owner == _sessionKey() && _loaded;
  bool busy(String key) => _owner == _sessionKey() && _busy.contains(key);
  bool get available => _sessionKey() != null;
  static String? _identity(String url) {
    for (final store in PartnerWebLinkPolicy.merchantHosts.keys) {
      final parsed = PartnerWebLinkPolicy.productUri(store, url);
      if (parsed == null) continue;
      final path = parsed.path.toLowerCase().replaceFirst(RegExp(r'/$'), '');
      final key = switch (store) {
        'Reserved' => RegExp(
          r'([a-z0-9]{5}-[a-z0-9]{3})$',
        ).firstMatch(path)?.group(1),
        'H&M' => RegExp(r'(\d+)\.html$').firstMatch(path)?.group(1),
        'Sportisimo' => RegExp(r'/(\d+)$').firstMatch(path)?.group(1),
        'Decathlon' =>
          RegExp(r'/(\d+/[a-z0-9]+)$').firstMatch(path)?.group(1) ??
              RegExp(r'^/p/(\d+-\d+)-').firstMatch(path)?.group(1),
        _ => null,
      };
      return '$store|${key ?? path}';
    }
    return null;
  }

  WishlistWebItem? byUrl(String url) {
    for (final item in items) {
      if (item.url == url) return item;
      final identity = _identity(url);
      if (identity != null && identity == _identity(item.url)) return item;
    }
    return null;
  }

  bool _syncSession() {
    final uid = _sessionKey();
    if (uid != _owner) {
      _owner = uid;
      _generation++;
      _revision++;
      _items = [];
      _busy = {};
      _loading = false;
      _loaded = false;
      error = null;
    }
    return uid != null;
  }

  bool _current(int generation) =>
      _generation == generation && _owner == _sessionKey();
  Future<void> load({bool force = false}) async {
    if (!_syncSession() || _loading || (_loaded && !force)) return;
    final generation = _generation, revision = _revision;
    _loading = true;
    error = null;
    notifyListeners();
    try {
      final result = await gateway.list();
      if (!_current(generation)) return;
      if (_revision == revision) {
        _items = result;
        _loaded = true;
      }
    } catch (e) {
      if (_current(generation)) error = e;
    } finally {
      if (_current(generation)) {
        _loading = false;
        notifyListeners();
      }
    }
  }

  Future<WishlistWebItem?> _mutate(
    String key,
    Future<WishlistWebItem?> Function() doWork, {
    String? removeId,
  }) async {
    if (!_syncSession()) throw StateError('unauthenticated');
    if (_busy.contains(key)) return null;
    final generation = _generation;
    _busy.add(key);
    _revision++;
    notifyListeners();
    try {
      final item = await doWork();
      if (!_current(generation)) return null;
      error = null;
      if (removeId != null) _items.removeWhere((i) => i.itemId == removeId);
      if (item != null) {
        _items.removeWhere((i) => i.itemId == item.itemId);
        _items.add(item);
      }
      _revision++;
      return item;
    } finally {
      if (_current(generation)) {
        _busy.remove(key);
        notifyListeners();
      }
    }
  }

  Future<WishlistWebItem?> add(String url, {Map<String, dynamic>? preview}) =>
      _mutate(url, () => gateway.add(url, preview: preview));
  Future<WishlistWebItem?> update(
    WishlistWebItem item, {
    required int? targetPriceMinor,
    required String? size,
    required bool enabled,
  }) => _mutate(
    item.itemId,
    () => gateway.update(
      item.itemId,
      targetPriceMinor: targetPriceMinor,
      size: size,
      enabled: enabled,
    ),
  );
  Future<void> remove(WishlistWebItem item) async {
    await _mutate(item.itemId, () async {
      await gateway.remove(item.itemId);
      return null;
    }, removeId: item.itemId);
  }

  Future<WishlistWebItem?> refresh(WishlistWebItem item) =>
      _mutate(item.itemId, () => gateway.refresh(item.itemId));
  Future<WishlistWebItem?> acknowledge(WishlistWebItem item) =>
      _mutate(item.itemId, () => gateway.acknowledge(item.itemId));
}
