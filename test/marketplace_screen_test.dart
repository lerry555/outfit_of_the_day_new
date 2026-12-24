import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/marketplace_service.dart';
import 'package:outfitofTheDay/screens/shopping/marketplace_screen.dart';

const first = MarketProduct(
  id: 'a',
  name: 'Basic tričko',
  brand: 'Atelier',
  category: 't_shirt',
  color: 'white',
  colorLabel: 'Biela',
  audience: 'men',
  store: 'Atelier Demo',
  priceMinor: 1290,
  sizes: {'M': 'AVAILABLE', 'S': 'UNAVAILABLE', 'L': 'UNKNOWN'},
);
const second = MarketProduct(
  id: 'b',
  name: 'Basic tričko',
  brand: 'Urban',
  category: 't_shirt',
  color: 'white',
  colorLabel: 'Biela',
  audience: 'men',
  store: 'Urban Demo',
  priceMinor: 1590,
  sizes: {'M': 'AVAILABLE'},
);

class FakeMarket implements MarketplaceGateway {
  final ids = <String>{};
  final calls = <Map<String, dynamic>>[];
  @override
  Future<MarketplacePage> search(Map<String, dynamic> query) async {
    calls.add(query);
    return MarketplacePage(
      items: query['offset'] == 24 ? [second] : [first],
      options: const {
        'categories': [
          {'id': 't_shirt', 'label': 'Tričká'},
        ],
        'colors': [
          {'id': 'white', 'label': 'Biela'},
        ],
        'stores': [
          {'id': 'atelier', 'label': 'Atelier Demo'},
          {'id': 'urban', 'label': 'Urban Demo'},
        ],
        'audiences': [
          {'id': 'men', 'label': 'Pánske'},
        ],
        'sizes': ['S', 'M', 'L'],
      },
      savedIds: ids.toSet(),
      total: 2,
      nextOffset: query['offset'] == 24 ? null : 24,
      cursor: 'page',
    );
  }

  @override
  Future<List<MarketProduct>> saved() async => [
    if (ids.contains('a')) first,
    if (ids.contains('b')) second,
  ];
  @override
  Future<Set<String>> change(String id, bool save) async {
    if (save) {
      ids.add(id);
    } else {
      ids.remove(id);
    }
    return ids.toSet();
  }
}

void main() {
  testWidgets('header wishlist opens and returns to the same filtered market', (
    tester,
  ) async {
    final gateway = FakeMarket();
    final favorites = MarketplaceFavorites(
      gateway: gateway,
      sessionKey: () => 'owner',
    );
    await tester.pumpWidget(
      MaterialApp(
        home: MarketplaceScreen(
          gateway: gateway,
          favorites: favorites,
          wishlistBuilder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Wishlist')),
            body: const Text('Saved items'),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('market-category-t_shirt')));
    await tester.pumpAndSettle();
    final requests = gateway.calls.length;
    expect(find.byKey(const Key('market-wishlist')), findsOneWidget);
    await tester.tap(find.byKey(const Key('market-wishlist')));
    await tester.pumpAndSettle();
    expect(find.text('Saved items'), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Marketplace'), findsOneWidget);
    expect(gateway.calls.length, requests);
    expect(gateway.calls.last['category'], 't_shirt');
    await tester.pumpWidget(const SizedBox());
    favorites.dispose();
  });
  testWidgets(
    'category, size, color, max price, search, pagination, and wishlist heart use exact query',
    (tester) async {
      final gateway = FakeMarket(),
          fav = MarketplaceFavorites(
            gateway: gateway,
            sessionKey: () => 'owner',
          );
      await tester.pumpWidget(
        MaterialApp(
          home: MarketplaceScreen(gateway: gateway, favorites: fav),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('2 produkty'), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('market-category-t_shirt')));
      await tester.pumpAndSettle();
      expect(gateway.calls.last['category'], 't_shirt');
      await tester.tap(find.byKey(const Key('market-filters')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('market-filter-size')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('M').last);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('market-filter-color')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Biela').last);
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('market-price-limit')));
      await tester.enterText(find.byKey(const Key('market-price-limit')), '30');
      await tester.ensureVisible(find.byKey(const Key('market-apply-filters')));
      await tester.tap(find.byKey(const Key('market-apply-filters')));
      await tester.pumpAndSettle();
      expect(gateway.calls.last['size'], 'M');
      expect(gateway.calls.last['color'], 'white');
      expect(gateway.calls.last['maxPriceMinor'], 3000);
      await tester.enterText(find.byKey(const Key('market-search')), 'tricko');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(gateway.calls.last['search'], 'tricko');
      await tester.ensureVisible(find.byKey(const ValueKey('market-heart-a')));
      await tester.tap(find.byKey(const ValueKey('market-heart-a')));
      await tester.pumpAndSettle();
      expect(gateway.ids, {'a'});
      await tester.ensureVisible(find.text('Načítať ďalšie'));
      await tester.tap(find.text('Načítať ďalšie'));
      await tester.pumpAndSettle();
      expect(gateway.calls.last['offset'], 24);
      expect(gateway.calls.last['cursor'], 'page');
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: MarketplaceDemoWishlistSection(favorites: fav)),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('market-saved-a')), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('market-saved-a')));
      await tester.pumpAndSettle();
      expect(find.text('Veľkosti v ukážkovom obchode'), findsOneWidget);
      expect(find.text('Nákup'), findsNothing);
      await tester.tap(find.text('Zavrieť detail'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const ValueKey('market-heart-a')));
      await tester.pumpAndSettle();
      expect(gateway.ids, isEmpty);
      expect(find.byKey(const ValueKey('market-saved-a')), findsNothing);
      await tester.pumpWidget(const SizedBox());
      fav.dispose();
    },
  );
  test(
    'demo product parser refuses real-looking unlabelled payload and malformed price',
    () {
      expect(
        MarketProduct.parse({
          'demo': false,
          'id': 'x',
          'currency': 'EUR',
          'priceMinor': 100,
        }),
        isNull,
      );
      expect(
        MarketProduct.parse({
          'demo': true,
          'id': 'x',
          'currency': 'EUR',
          'priceMinor': -1,
        }),
        isNull,
      );
    },
  );
  test(
    'public product keeps exact verified source photo and live wishlist link',
    () {
      final raw = <String, dynamic>{
        'demo': false,
        'publicPreview': true,
        'id': 'good',
        'currency': 'EUR',
        'priceMinor': 495,
        'checkedAt': 1798109710580,
        'name': 'Biele tričko',
        'store': 'Decathlon',
        'url':
            'https://www.decathlon.sk/p/panske-bavlnene-fitness-tricko-sportee-100-biele/303213/c227m8667940',
        'imageUrl': 'https://contents.mediadecathlon.com/p123/test.jpg',
        'sizes': [],
      };
      final product = MarketProduct.parse(raw);
      expect(product?.isPublic, true);
      expect(product?.publicProduct?.store, 'Decathlon');
      expect(product?.sizes, isEmpty);
      expect(
        MarketProduct.parse({
          ...raw,
          'imageUrl': 'https://evil.example/garment.jpg',
        }),
        isNull,
      );
    },
  );
  testWidgets(
    'all sizes sit above price, available selected size is highlighted, unavailable crossed out',
    (tester) async {
      final gateway = FakeMarket(),
          fav = MarketplaceFavorites(
            gateway: gateway,
            sessionKey: () => 'owner',
          );
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SizedBox(
              width: 170,
              height: 300,
              child: MarketProductCard(
                product: first,
                favorites: fav,
                selectedSize: 'M',
              ),
            ),
          ),
        ),
      );
      final m = tester.widget<Text>(
        find.byKey(const ValueKey('market-size-M')),
      );
      final s = tester.widget<Text>(
        find.byKey(const ValueKey('market-size-S')),
      );
      final l = tester.widget<Text>(
        find.byKey(const ValueKey('market-size-L')),
      );
      expect(m.style!.fontWeight, FontWeight.w800);
      expect(s.style!.decoration, TextDecoration.lineThrough);
      expect(l.data, 'L?');
      expect(
        tester.getTopLeft(find.byKey(const ValueKey('market-size-M'))).dy,
        lessThan(tester.getTopLeft(find.text('12,90 €')).dy),
      );
      await tester.pumpWidget(const SizedBox());
      fav.dispose();
    },
  );
  test(
    'direct outbound opener uses exact verified link, never a fake affiliate redirect',
    () async {
      final raw = <String, dynamic>{
        'demo': false,
        'publicPreview': true,
        'id': 'good',
        'currency': 'EUR',
        'priceMinor': 495,
        'checkedAt': 1798109710580,
        'name': 'Biele tričko',
        'store': 'Decathlon',
        'url':
            'https://www.decathlon.sk/p/panske-bavlnene-fitness-tricko-sportee-100-biele/303213/c227m8667940',
        'imageUrl': 'https://contents.mediadecathlon.com/p123/test.jpg',
        'sizes': [],
      };
      Uri? opened;
      expect(
        await openMarketplaceProduct(
          MarketProduct.parse(raw)!,
          openLink: (uri) async {
            opened = uri;
            return true;
          },
        ),
        true,
      );
      expect(opened.toString(), raw['url']);
      expect(
        await openMarketplaceProduct(
          first,
          openLink: (_) async => throw StateError('must not launch demo'),
        ),
        false,
      );
    },
  );
  test('favorites never leak across account change', () async {
    final gateway = FakeMarket();
    String? owner = 'one';
    final fav = MarketplaceFavorites(gateway: gateway, sessionKey: () => owner);
    await fav.toggle(first);
    expect(fav.contains(first.id), true);
    owner = 'two';
    expect(fav.contains(first.id), false);
    expect(fav.items, isEmpty);
    fav.dispose();
  });
}
