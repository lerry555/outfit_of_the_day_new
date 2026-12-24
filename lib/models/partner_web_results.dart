import 'shopping_ui_feature_flags.dart';

/// Test web results are display-only snapshots. Never treat them as inventory,
/// partner catalog IDs, wishlist candidates or authoritative wardrobe facts.
abstract final class PartnerWebLinkPolicy {
  static const merchantHosts = <String, Set<String>>{
    'Reserved': {'reserved.com', 'www.reserved.com'},
    'H&M': {'hm.com', 'www.hm.com', 'www2.hm.com'},
    'Sportisimo': {'sportisimo.sk', 'www.sportisimo.sk'},
    'Decathlon': {'decathlon.sk', 'www.decathlon.sk'},
  };

  static String? storeName(Object? value) {
    if (value is! String) return null;
    for (final name in merchantHosts.keys) {
      if (value.trim().toLowerCase() == name.toLowerCase()) return name;
    }
    return null;
  }

  static Uri? _safeHttps(Object? value) {
    if (value is! String ||
        value.isEmpty ||
        value.length > 1500 ||
        !value.startsWith('https://') ||
        value.substring(8).split('/').first.contains('@') ||
        value != value.trim() ||
        RegExp(r'[\x00-\x20\x7f\\]').hasMatch(value) ||
        RegExp(
          r'%(?:00|0a|0d|2f|5c|25)',
          caseSensitive: false,
        ).hasMatch(value)) {
      return null;
    }
    final uri = Uri.tryParse(value);
    if (uri == null ||
        uri.scheme != 'https' ||
        !uri.hasAuthority ||
        uri.authority.contains('@') ||
        uri.userInfo.isNotEmpty ||
        (uri.hasPort && uri.port != 443) ||
        uri.hasFragment ||
        uri.path.isEmpty ||
        uri.path == '/' ||
        uri.path.contains('%') ||
        uri.path.contains('//') ||
        uri.pathSegments.any((segment) => segment == '.' || segment == '..')) {
      return null;
    }
    return uri;
  }

  static Uri? productUri(String store, Object? value) {
    final uri = _safeHttps(value);
    if (uri == null ||
        merchantHosts[store]?.contains(uri.host) != true ||
        uri.hasQuery)
      return null;
    // Do not open merchant redirect/tracking/login endpoints even when the
    // hostname matches. Product paths must point to a Slovak shop page.
    if (RegExp(
      r'(?:^|/)(?:redirect|redir|out|goto|click|track|url|login|account|checkout|cart)(?:/|$)',
      caseSensitive: false,
    ).hasMatch(uri.path))
      return null;
    final path = uri.path.toLowerCase();
    final productPath = switch (store) {
      'Reserved' => RegExp(
        r'^/sk/sk/[a-z0-9][a-z0-9-]*-[a-z0-9]{5}-[a-z0-9]{3}/?$',
      ).hasMatch(path),
      'H&M' => RegExp(r'^/sk_sk/productpage\.\d{8,15}\.html$').hasMatch(path),
      'Sportisimo' => RegExp(
        r'^/[a-z0-9-]+/[a-z0-9-]+/\d{4,12}/?$',
      ).hasMatch(path),
      'Decathlon' => RegExp(
        r'^/p/(?:[a-z0-9-]+/\d{4,12}(?:/[a-z0-9]+)?/?|\d{4,12}(?:-\d{4,12})?-[a-z0-9-]+\.html)$',
      ).hasMatch(path),
      _ => false,
    };
    return productPath ? uri : null;
  }

  static Uri? imageUri(String store, Object? value) {
    final uri = _safeHttps(value);
    if (uri == null ||
        uri.hasQuery ||
        !RegExp(
          r'\.(?:jpg|jpeg|png|webp)$',
          caseSensitive: false,
        ).hasMatch(uri.path))
      return null;
    // These are the only explicitly approved merchant/image origins. Other
    // CDN links remain omitted until their exact host is reviewed.
    final approvedHosts = merchantHosts[store];
    if (approvedHosts?.contains(uri.host) != true &&
        !(store == 'Reserved' && uri.host == 'static.reserved.com') &&
        !(store == 'H&M' && uri.host == 'image.hm.com') &&
        !(store == 'Decathlon' && uri.host == 'contents.mediadecathlon.com'))
      return null;
    return uri;
  }
}

String? _text(Object? value, int maxLength) {
  if (value is! String || RegExp(r'[\x00-\x1f\x7f]').hasMatch(value))
    return null;
  final str = value.trim();
  return str.isNotEmpty && str.length <= maxLength ? str : null;
}

class PartnerWebProduct {
  const PartnerWebProduct._({
    required this.name,
    required this.store,
    required this.url,
    this.brand,
    this.priceText,
    this.sizeText,
    this.imageUrl,
    this.reason,
  });

  final String name;
  final String store;
  final String url;
  final String? brand;
  final String? priceText;
  final String? sizeText;
  final String? imageUrl;
  final String? reason;

  static PartnerWebProduct? parse(Object? raw) {
    if (raw is! Map) return null;
    final name = _text(raw['name'], 200);
    final store = PartnerWebLinkPolicy.storeName(raw['store']);
    if (name == null || store == null) return null;
    final url = PartnerWebLinkPolicy.productUri(store, raw['url']);
    if (url == null) return null;
    return PartnerWebProduct._(
      name: name,
      store: store,
      url: url.toString(),
      brand: _text(raw['brand'], 80),
      priceText: _text(raw['priceText'], 80),
      sizeText: _text(raw['sizeText'], 180),
      imageUrl: PartnerWebLinkPolicy.imageUri(
        store,
        raw['imageUrl'],
      )?.toString(),
      reason: _text(raw['reason'], 320),
    );
  }

  Map<String, dynamic> toMap() => {
    'name': name,
    'store': store,
    'url': url,
    if (brand != null) 'brand': brand,
    if (priceText != null) 'priceText': priceText,
    if (sizeText != null) 'sizeText': sizeText,
    if (imageUrl != null) 'imageUrl': imageUrl,
    if (reason != null) 'reason': reason,
  };
}

class PartnerWebResults {
  const PartnerWebResults._({
    required this.status,
    required this.searchedStores,
    required this.products,
  });
  final String status;
  final List<String> searchedStores;
  final List<PartnerWebProduct> products;

  static PartnerWebResults? parse(Object? raw) {
    if (!ShoppingUiFeatureFlags.mayExposeCatalog ||
        raw is! Map ||
        raw['testMode'] != true ||
        raw['status'] is! String ||
        !const {'results', 'empty', 'unavailable'}.contains(raw['status']) ||
        raw['products'] is! List ||
        raw['searchedStores'] is! List)
      return null;
    final storeNames = (raw['searchedStores'] as List)
        .take(4)
        .map(PartnerWebLinkPolicy.storeName)
        .whereType<String>()
        .toSet();
    final seen = <String>{};
    final entries = <PartnerWebProduct>[];
    if (raw['status'] == 'results') {
      for (final value in (raw['products'] as List).take(12)) {
        final product = PartnerWebProduct.parse(value);
        if (product != null &&
            storeNames.contains(product.store) &&
            seen.add(product.url))
          entries.add(product);
      }
    }
    // Malformed purported results cannot be mistaken for a successful, empty
    // verified search. Keep the text reply and show a clear unavailable state.
    final status = raw['status'] == 'results' && entries.isEmpty
        ? 'unavailable'
        : raw['status'] as String;
    return PartnerWebResults._(
      status: status,
      searchedStores: List.unmodifiable(storeNames),
      products: List.unmodifiable(entries),
    );
  }

  Map<String, dynamic> toMap() => {
    'testMode': true,
    'status': status,
    'searchedStores': searchedStores,
    'products': [for (final product in products) product.toMap()],
  };
}
