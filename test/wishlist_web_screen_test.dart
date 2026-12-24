import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/wishlist_web_service.dart';
import 'package:outfitofTheDay/Services/wishlist_notification_router.dart';
import 'package:outfitofTheDay/models/partner_web_results.dart';
import 'package:outfitofTheDay/screens/shopping/wishlist_web_screen.dart';
import 'package:outfitofTheDay/widgets/partner_web_result_card.dart';

const url = 'https://www.decathlon.sk/p/panska-obuv/352773/c71c407m8871780';
const url2 = 'https://www.decathlon.sk/p/ina-obuv/352774/c71c407m8871780';
WishlistWebItem item({
  String id = 'a',
  String link = url,
  bool enabled = false,
  int? target,
  String? size,
  String priceState = 'off',
  String sizeState = 'off',
  bool stale = false,
  bool highlight = false,
}) => WishlistWebItem(
  itemId: id,
  url: link,
  name: 'Turistická obuv $id',
  store: 'Decathlon',
  priceMinor: 850,
  targetPriceMinor: target,
  size: size,
  enabled: enabled,
  priceState: priceState,
  sizeState: sizeState,
  checkedAt: DateTime.now().millisecondsSinceEpoch,
  stale: stale,
  highlight: highlight,
  knownSizes: const ['S', 'M', '42'],
  availableSizes: const ['M'],
);

class FakeGateway implements WishlistWebGateway {
  final List<WishlistWebItem> data = [];
  int added = 0, removed = 0, updated = 0, ack = 0, refreshes = 0;
  bool failList = false;
  @override
  Future<List<WishlistWebItem>> list() async {
    if (failList) throw StateError("temporary error");
    return data.toList();
  }

  @override
  Future<WishlistWebItem> add(
    String link, {
    Map<String, dynamic>? preview,
  }) async {
    added++;
    for (final i in data) {
      if (i.url == link) return i;
    }
    final i = item(link: link, id: 'a');
    data.add(i);
    return i;
  }

  @override
  Future<WishlistWebItem> update(
    String itemId, {
    required int? targetPriceMinor,
    required String? size,
    required bool enabled,
  }) async {
    updated++;
    final old = data.singleWhere((i) => i.itemId == itemId);
    final i = item(
      id: itemId,
      link: old.url,
      enabled: enabled,
      target: targetPriceMinor,
      size: size,
      priceState: targetPriceMinor != null ? 'met' : 'off',
      sizeState: size != null ? 'unmet' : 'off',
    );
    data.removeWhere((i) => i.itemId == itemId);
    data.add(i);
    return i;
  }

  @override
  Future<void> remove(String itemId) async {
    removed++;
    data.removeWhere((i) => i.itemId == itemId);
  }

  @override
  Future<WishlistWebItem> refresh(String itemId) async {
    refreshes++;
    return data.singleWhere((i) => i.itemId == itemId);
  }

  @override
  Future<WishlistWebItem> acknowledge(String itemId) async {
    ack++;
    final old = data.singleWhere((i) => i.itemId == itemId);
    final i = item(
      id: itemId,
      link: old.url,
      enabled: old.enabled,
      target: old.targetPriceMinor,
      size: old.size,
      priceState: old.priceState,
      sizeState: old.sizeState,
    );
    data.remove(old);
    data.add(i);
    return i;
  }
}

void main() {
  test('successful add clears prior temporary list error', () async {
    final fake = FakeGateway()..failList = true;
    final ctrl = WishlistWebController(
      gateway: fake,
      sessionKey: () => 'tester',
    );
    await ctrl.load();
    expect(ctrl.error, isNotNull);
    await ctrl.add(url);
    expect(ctrl.error, isNull);
    expect(ctrl.items.length, 1);
    ctrl.dispose();
  });
  testWidgets(
    'blocked retailer suspends polling and reports unknown instead of green',
    (tester) async {
      final parsed = WishlistWebItem.parse({
        'itemId': 'a',
        'url': url,
        'store': 'Decathlon',
        'name': 'Topánky',
        'currency': 'EUR',
        'priceMinor': 850,
        'checkedAt': DateTime.now().millisecondsSinceEpoch,
        'enabled': true,
        'targetPriceMinor': 1000,
        'size': 'S',
        'priceState': 'met',
        'sizeState': 'met',
        'pollingSuspended': true,
      })!;
      expect(parsed.pollingSuspended, true);
      expect(parsed.effectiveStatus, 'unknown');
      final fake = FakeGateway()..data.add(parsed);
      final ctrl = WishlistWebController(
        gateway: fake,
        sessionKey: () => 'tester',
      );
      await tester.pumpWidget(
        MaterialApp(
          home: WishlistWebScreen(controller: ctrl, showCatalog: false),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('wishlist-polling-suspended-a')),
        findsOneWidget,
      );
      expect(find.text('Cena do 10,00 €: zatiaľ neoverená'), findsOneWidget);
      expect(find.text('Veľkosť S: dostupnosť neoverená'), findsOneWidget);
      expect(find.text('Veľkosť S je skladom'), findsNothing);
      expect(find.byKey(const ValueKey('wishlist-refresh-a')), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      ctrl.dispose();
    },
  );
  test(
    'status derives from enabled conditions, not painted status or stale facts',
    () {
      expect(item().effectiveStatus, 'neutral');
      expect(
        item(
          enabled: true,
          target: 1000,
          size: 'S',
          priceState: 'unmet',
          sizeState: 'unmet',
        ).effectiveStatus,
        'red',
      );
      expect(
        item(
          enabled: true,
          target: 1000,
          size: 'S',
          priceState: 'met',
          sizeState: 'unmet',
        ).effectiveStatus,
        'amber',
      );
      expect(
        item(
          enabled: true,
          target: 1000,
          size: 'S',
          priceState: 'met',
          sizeState: 'unknown',
        ).effectiveStatus,
        'amber',
      );
      expect(
        item(
          enabled: true,
          target: 1000,
          size: 'S',
          priceState: 'met',
          sizeState: 'met',
        ).effectiveStatus,
        'green',
      );
      expect(
        item(enabled: true, target: 1000, priceState: 'met').effectiveStatus,
        'green',
      );
      expect(
        item(
          enabled: true,
          target: 1000,
          size: 'S',
          priceState: 'met',
          sizeState: 'met',
          stale: true,
        ).effectiveStatus,
        'unknown',
      );
      expect(
        item(enabled: true, size: '42', sizeState: 'unknown').effectiveStatus,
        'unknown',
      );
      expect(wishlistEuro(850), '8,50 €');
    },
  );
  test('parses only approved product and image links', () {
    final parsed = WishlistWebItem.parse({
      'itemId': 'a',
      'store': 'Decathlon',
      'url': url,
      'name': 'Topánky',
      'currency': 'EUR',
      'priceMinor': 850,
      'imageUrl': 'https://evil.example/x.jpg',
      'enabled': true,
      'size': 'S',
      'sizeState': 'unknown',
    })!;
    expect(parsed.imageUrl, isNull);
    expect(parsed.priceMinor, 850);
    expect(parsed.effectiveStatus, 'unknown');
    expect(
      WishlistWebItem.parse({
        'itemId': 'a',
        'store': 'Decathlon',
        'url': 'https://evil.example/x',
      }),
      isNull,
    );
  });
  test('controller clears persisted hearts on account change', () async {
    final fake = FakeGateway()..data.add(item());
    String? uid = 'one';
    final ctrl = WishlistWebController(gateway: fake, sessionKey: () => uid);
    await ctrl.load();
    expect(ctrl.byUrl(url), isNotNull);
    uid = 'two';
    expect(ctrl.items, isEmpty);
    fake.data.clear();
    await ctrl.load();
    expect(ctrl.items, isEmpty);
    ctrl.dispose();
  });
  testWidgets(
    'paste URL, inactive bell, set price and size, open exact product, remove only on confirm',
    (tester) async {
      final fake = FakeGateway();
      final ctrl = WishlistWebController(
        gateway: fake,
        sessionKey: () => 'tester',
      );
      Uri? opened;
      await tester.pumpWidget(
        MaterialApp(
          home: WishlistWebScreen(
            controller: ctrl,
            showCatalog: false,
            openLink: (uri) async {
              opened = uri;
              return true;
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('wishlist-add-link')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('wishlist-url-input')), url);
      await tester.tap(find.byKey(const Key('wishlist-url-save')));
      await tester.pumpAndSettle();
      expect(fake.added, 1);
      expect(find.byTooltip('Zapnúť sledovanie'), findsOneWidget);
      expect(find.text('Sledovanie vypnuté'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('wishlist-bell-a')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('wishlist-price-input')),
        '10,00',
      );
      await tester.enterText(find.byKey(const Key('wishlist-size-input')), 'S');
      await tester.ensureVisible(
        find.byKey(const Key('wishlist-tracking-save')),
      );
      await tester.tap(find.byKey(const Key('wishlist-tracking-save')));
      await tester.pumpAndSettle();
      expect(fake.updated, 1);
      expect(fake.data.single.targetPriceMinor, 1000);
      expect(fake.data.single.size, 'S');
      expect(find.text('Cena je v limite 10,00 €'), findsOneWidget);
      expect(find.text('Veľkosť S nie je skladom'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('wishlist-open-a')));
      expect(opened, Uri.parse(url));
      await tester.tap(find.byKey(const ValueKey('wishlist-refresh-a')));
      await tester.pumpAndSettle();
      expect(fake.refreshes, 1);
      await tester.tap(find.byKey(const ValueKey('wishlist-remove-a')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Ponechať'));
      await tester.pumpAndSettle();
      expect(fake.removed, 0);
      await tester.tap(find.byKey(const ValueKey('wishlist-remove-a')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Odstrániť'));
      await tester.pumpAndSettle();
      expect(fake.removed, 1);
      await tester.pumpWidget(const SizedBox());
      ctrl.dispose();
    },
  );
  testWidgets(
    'heart state persists across chat history remount, remove confirmed only',
    (tester) async {
      final fake = FakeGateway();
      final ctrl = WishlistWebController(
        gateway: fake,
        sessionKey: () => 'tester',
      );
      final results = PartnerWebResults.parse({
        'testMode': true,
        'status': 'results',
        'searchedStores': ['Decathlon'],
        'products': [
          {'name': 'Topánky', 'store': 'Decathlon', 'url': url},
        ],
      })!;
      Widget app() => MaterialApp(
        home: Scaffold(
          body: PartnerWebResultCard(
            results: results,
            wishlistController: ctrl,
          ),
        ),
      );
      await tester.pumpWidget(app());
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('partner-wishlist-$url')));
      await tester.pumpAndSettle();
      expect(fake.added, 1);
      expect(find.byTooltip('Vo wishliste'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      await tester.pumpAndSettle();
      await tester.pumpWidget(app());
      await tester.pumpAndSettle();
      expect(find.byTooltip('Vo wishliste'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('partner-wishlist-$url')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Ponechať'));
      await tester.pumpAndSettle();
      expect(fake.removed, 0);
      await tester.pumpWidget(const SizedBox());
      ctrl.dispose();
    },
  );
  testWidgets(
    'green row first, one-time highlight and notification target exact item',
    (tester) async {
      final fake = FakeGateway()
        ..data.addAll([
          item(
            id: 'b',
            link: url2,
            enabled: true,
            target: 1000,
            size: 'S',
            priceState: 'unmet',
            sizeState: 'unmet',
          ),
          item(
            enabled: true,
            target: 1000,
            size: 'S',
            priceState: 'met',
            sizeState: 'met',
            highlight: true,
          ),
        ]);
      final ctrl = WishlistWebController(
        gateway: fake,
        sessionKey: () => 'tester',
      );
      final navKey = GlobalKey<NavigatorState>();
      final router = WishlistNotificationRouter(
        navigatorKey: navKey,
        isAuthenticated: () => true,
        mayExposeCatalog: () => true,
        webController: ctrl,
      );
      await tester.pumpWidget(
        MaterialApp(
          navigatorKey: navKey,
          home: WishlistWebScreen(controller: ctrl, showCatalog: false),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        tester.getTopLeft(find.byKey(const ValueKey('wishlist-row-a'))).dy,
        lessThan(
          tester.getTopLeft(find.byKey(const ValueKey('wishlist-row-b'))).dy,
        ),
      );
      expect(fake.ack, 1);
      expect(
        router.parseData({
          'type': 'WISHLIST_WEB_V1_ITEM',
          'url': 'https://evil.example',
        }),
        isNull,
      );
      router.handleData({
        'type': 'WISHLIST_WEB_V1_ITEM',
        'wishlistItemId': 'b',
      });
      await tester.pumpAndSettle();
      final screen = tester.widget<WishlistWebScreen>(
        find.byType(WishlistWebScreen).last,
      );
      expect(screen.initialItemId, 'b');
      expect(
        tester.getTopLeft(find.byKey(const ValueKey('wishlist-row-b'))).dy,
        lessThan(
          tester.getTopLeft(find.byKey(const ValueKey('wishlist-row-a'))).dy,
        ),
      );
      expect(fake.ack, 1);
      await tester.pumpWidget(const SizedBox());
      ctrl.dispose();
    },
  );
}
