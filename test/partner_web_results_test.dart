import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/stylist_simple_agent_service_v1.dart';
import 'package:outfitofTheDay/Services/stylist_notification_intent.dart';
import 'package:outfitofTheDay/models/partner_web_results.dart';
import 'package:outfitofTheDay/screens/stylist_chat_screen.dart';
import 'package:outfitofTheDay/widgets/partner_web_result_card.dart';
import 'stylist_entry_flow_test.dart' show Entry, answer;

const hmUrl = 'https://www2.hm.com/sk_sk/productpage.1224142004.html';
const sportUrl = 'https://www.sportisimo.sk/test/obuv/123456/';
const decathlonUrl =
    'https://www.decathlon.sk/p/panska-obuv/335193/c382c274m8796238';
const reservedUrl = 'https://www.reserved.com/sk/sk/kozene-mokasiny-123ab-99x';

Map<String, dynamic> product({
  String store = 'H&M',
  String url = hmUrl,
  String name = 'Hnedé mokasíny',
}) => {
  'name': name,
  'store': store,
  'url': url,
  'brand': 'Test značka',
  'reason': 'Hnedá farba zladí topánky s outfitom.',
};

Map<String, dynamic> results({
  String status = 'results',
  List<Object>? products,
  List<String> stores = const ['Reserved', 'H&M', 'Sportisimo', 'Decathlon'],
}) => {
  'testMode': true,
  'status': status,
  'searchedStores': stores,
  'products': products ?? [product()],
};

Map<String, dynamic> response({
  String action = 'shop',
  bool outfitChanged = false,
  Object? webResults,
}) => {
  'v2': true,
  'action': action,
  'simpleAgent': true,
  'ok': true,
  'failClosed': false,
  'stylistComment': 'Tu sú možnosti z testovacích obchodov.',
  'resultingOutfitItemIds': ['shirt', 'pants'],
  'displayItemIds': [],
  'outfitChanged': outfitChanged,
  'resultingOutfitItems': [
    {'id': 'shirt', 'name': 'Košeľa'},
    {'id': 'pants', 'name': 'Nohavice'},
  ],
  'displayItems': [],
  'partnerWebResults': webResults ?? results(),
};

void main() {
  test('store/product origin validated and SKU links preserved', () {
    final parsed = PartnerWebResults.parse(
      results(
        products: [
          product(),
          product(store: 'Reserved', url: reservedUrl),
          product(store: 'Sportisimo', url: sportUrl),
          product(store: 'Decathlon', url: decathlonUrl),
        ],
      ),
    )!;
    expect(parsed.products.map((p) => p.url), [
      hmUrl,
      reservedUrl,
      sportUrl,
      decathlonUrl,
    ]);
    expect(parsed.status, 'results');
    expect(parsed.products.first.priceText, isNull);
    expect(parsed.products.first.sizeText, isNull);
  });

  test(
    'rejects spoofed host, userinfo, insecure URL, query redirect and wrong market',
    () {
      final bad = [
        'http://www2.hm.com/sk_sk/productpage.1224142004.html',
        'https://hm.com.attacker.test/sk_sk/productpage.1224142004.html',
        'https://www2.hm.com@attacker.test/sk_sk/productpage.1224142004.html',
        'https://attacker@www2.hm.com/sk_sk/productpage.1224142004.html',
        'https://@www2.hm.com/sk_sk/productpage.1224142004.html',
        'https://www2.hm.com:8443/sk_sk/productpage.1224142004.html',
        '$hmUrl?redirect=https://attacker.test',
        '$hmUrl#fragment',
        'https://www2.hm.com/en_us/productpage.1224142004.html',
        'https://www2.hm.com/sk_sk/redirect',
        'https://www2.hm.com/sk_sk/productpage.12%2F24.html',
        decathlonUrl,
      ];
      final parsed = PartnerWebResults.parse(
        results(products: [for (final url in bad) product(url: url)]),
      )!;
      expect(parsed.products.map((p) => p.url), isEmpty);
      expect(parsed.status, 'unavailable');
      expect(
        PartnerWebLinkPolicy.productUri(
          'Reserved',
          'https://www.reserved.com/sk/sk/redirect',
        ),
        isNull,
      );
    },
  );

  test(
    'only searched stores, no duplicates, optional images from approved host',
    () {
      final parsed = PartnerWebResults.parse(
        results(
          stores: ['H&M'],
          products: [
            {
              ...product(),
              'imageUrl': 'https://image.hm.com/assets/product.jpg',
            },
            product(),
            product(store: 'Reserved', url: reservedUrl),
            {
              ...product(url: hmUrl.replaceFirst('1224142004', '1224142005')),
              'imageUrl': 'https://evil.test/image.jpg',
            },
            {
              ...product(url: hmUrl.replaceFirst('1224142004', '1224142006')),
              'imageUrl':
                  'https://image.hm.com/redirect?url=https://evil.test/x.jpg',
            },
          ],
        ),
      )!;
      expect(parsed.products.length, 3);
      expect(
        parsed.products.first.imageUrl,
        'https://image.hm.com/assets/product.jpg',
      );
      expect(parsed.products[1].imageUrl, isNull);
      expect(parsed.products[2].imageUrl, isNull);
      expect(
        PartnerWebResults.parse({...results(), 'testMode': false}),
        isNull,
      );
      expect(
        PartnerWebResults.parse({...results(), 'searchedStores': 'H&M'}),
        isNull,
      );
      expect(
        PartnerWebResults.parse(results(status: 'empty'))!.products,
        isEmpty,
      );
      expect(
        PartnerWebResults.parse(results(status: 'unavailable'))!.products,
        isEmpty,
      );
    },
  );

  test(
    'normal V2 shop DTO, job recovery, copy and history preserve cards without wardrobe mutation',
    () {
      final dto = StylistSimpleAgentResultV1.fromCallableData(response());
      expect(dto.partnerWebResults?.products.single.url, hmUrl);
      expect(dto.displayItems, isEmpty);
      expect(dto.outfitChanged, isFalse);
      expect(dto.resultingOutfitItemIds, ['shirt', 'pants']);
      final normalized = StylistSimpleAgentServiceV1.normalizeJobResult(
        response(),
      );
      final restored = StylistChatMessage.fromMap({
        ...normalized,
        'text': dto.stylistComment,
        'isUser': false,
      }).copyWith(sourceJobId: 'job-1');
      final saved = StylistChatMessage.fromMap(restored.toMap());
      expect(saved.partnerWebResults?.toMap(), dto.partnerWebResults?.toMap());
      expect(saved.sourceJobId, 'job-1');
      expect(saved.suggestedItems, isEmpty);
      expect(saved.attachments, isEmpty);
      expect(saved.resultingOutfitItems.map((e) => e['id']), [
        'shirt',
        'pants',
      ]);
      expect(
        StylistSimpleAgentResultV1.fromCallableData(
          response(action: 'chat'),
        ).partnerWebResults,
        isNull,
      );
      expect(
        StylistSimpleAgentResultV1.fromCallableData(
          response(action: 'generate_outfit', outfitChanged: true),
        ).partnerWebResults,
        isNull,
      );
      expect(
        StylistChatMessage.fromMap({
          ...saved.toMap(),
          'isUser': true,
        }).partnerWebResults,
        isNull,
      );
      expect(
        StylistChatMessage.fromMap({
          ...saved.toMap(),
          'suggestedItems': [
            {'id': 'foreign'},
          ],
        }).partnerWebResults,
        isNull,
      );
    },
  );

  testWidgets(
    'vertically stacked shopping cards only open a safe link on explicit tap',
    (tester) async {
      final visited = <Uri>[];
      final data = PartnerWebResults.parse(
        results(
          products: [
            product(),
            {
              ...product(
                store: 'Decathlon',
                url: decathlonUrl,
                name: 'Turistická obuv',
              ),
              'priceText': '49,99 €',
              'sizeText': 'Veľkosť EU 42: neoverená',
            },
          ],
        ),
      )!;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Align(
              alignment: Alignment.topLeft,
              child: SizedBox(
                width: 290,
                child: SingleChildScrollView(
                  child: PartnerWebResultCard(
                    results: data,
                    openLink: (uri) async {
                      visited.add(uri);
                      return true;
                    },
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      expect(visited, isEmpty);
      expect(find.text('Výsledky z testovacích obchodov'), findsOneWidget);
      expect(find.textContaining('Povolené obchody:'), findsOneWidget);
      expect(find.text('Cena neoverená'), findsOneWidget);
      expect(find.text('Dostupnosť veľkosti neoverená'), findsOneWidget);
      expect(find.text('49,99 €'), findsOneWidget);
      expect(find.text('Veľkosť EU 42: neoverená'), findsOneWidget);
      final first = find.byKey(const ValueKey('partner-product-$hmUrl'));
      final second = find.byKey(
        const ValueKey('partner-product-$decathlonUrl'),
      );
      expect(
        tester.getTopLeft(second).dy,
        greaterThan(tester.getBottomLeft(first).dy),
      );
      expect(find.text('Wishlist'), findsNothing);
      expect(find.byType(Image), findsNothing);
      await tester.tap(find.byKey(const ValueKey('partner-open-$hmUrl')));
      await tester.pumpAndSettle();
      expect(visited, [Uri.parse(hmUrl)]);
    },
  );

  testWidgets('empty and unavailable states never display fake products', (
    tester,
  ) async {
    for (final status in ['empty', 'unavailable']) {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: PartnerWebResultCard(
              results: PartnerWebResults.parse(results(status: status))!,
            ),
          ),
        ),
      );
      expect(find.text('Pozrieť v obchode'), findsNothing);
      expect(
        find.text(
          status == 'empty'
              ? 'Nenašli sa overené produkty zodpovedajúce požiadavke.'
              : 'Vyhľadávanie sa nepodarilo spoľahlivo dokončiť. Skús to neskôr.',
        ),
        findsOneWidget,
      );
    }
  });

  testWidgets(
    'real chat entry: consent, size, product result and reopened history preserve current outfit',
    (tester) async {
      tester.view.physicalSize = const Size(400, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final app = Entry();
      await app.mount(tester);
      await app.send(tester, 'Navrhni outfit.');
      final offer =
          answer('Toto je kompromis.', ids: ['shirt', 'pants', 'shoes'])
            ..['quickReplyMode'] = 'yes_no'
            ..['quickReplyPrompt'] = 'Pozriem mokasíny v obchodoch?';
      await app.resolve(tester, offer);
      final yes = find.byKey(const ValueKey('stylist-quick-reply-yes'));
      await tester.ensureVisible(yes);
      await tester.tap(yes);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 320));
      expect(app.requests.last['message'], 'Áno');
      expect(app.requests.last['supportsPartnerWebResults'], isTrue);
      final keep =
          answer('Akú veľkosť nosíš?', ids: ['shirt', 'pants', 'shoes'])
            ..['action'] = 'chat'
            ..['outfitChanged'] = false
            ..['displayItems'] = []
            ..['displayItemIds'] = [];
      await app.resolve(tester, keep);
      await app.send(tester, '42');
      expect(app.requests.last['currentOutfitItemIds'], [
        'shirt',
        'pants',
        'shoes',
      ]);
      final web = {
        ...keep,
        ...response(),
        'resultingOutfitItemIds': keep['resultingOutfitItemIds'],
        'resultingOutfitItems': keep['resultingOutfitItems'],
      };
      await app.resolve(tester, web);
      final cards = find.byKey(const ValueKey('partner-web-results'));
      expect(cards, findsOneWidget);
      final saved = app.store.chats.values.single['messages'].last;
      expect(saved['partnerWebResults']['products'].single['url'], hmUrl);
      expect(saved['suggestedItems'], isNull);
      expect(saved['resultingOutfitItems'].map((item) => item['id']), [
        'shirt',
        'pants',
        'shoes',
      ]);
      final title = app.store.chats.values.single['title'] as String;
      await tester.tap(find.byTooltip('Nový chat'));
      await tester.pumpAndSettle();
      expect(cards, findsNothing);
      await app.openHistory(tester, title);
      expect(cards, findsOneWidget);
      await app.send(tester, 'Ukáž celý outfit.');
      expect(app.requests.last['currentOutfitItemIds'], [
        'shirt',
        'pants',
        'shoes',
      ]);
      await app.resolve(tester, keep);
    },
  );
  test(
    'only product routes matching backend SKU grammar, no category or merchant redirects',
    () {
      expect(
        PartnerWebLinkPolicy.productUri(
          'Reserved',
          'https://www.reserved.com/sk/sk/muz/obuv',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'Reserved',
          'https://www.reserved.com/sk/sk/mokasiny',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'H&M',
          'https://www2.hm.com/sk_sk/productpage.12.html',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'Sportisimo',
          'https://www.sportisimo.sk/test/obuv/42',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'Sportisimo',
          'https://www.sportisimo.sk/test/obuv/extra/123456/',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'Decathlon',
          'https://www.decathlon.sk/p/kategoria',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'Decathlon',
          'https://www.decathlon.sk/mp/test/produkt/123456',
        ),
        isNull,
      );
      expect(
        PartnerWebLinkPolicy.productUri(
          'Decathlon',
          'https://www.decathlon.sk/p/123456-654321-panske-topanky.html',
        ),
        isNotNull,
      );
    },
  );

  test('Reserved image CDN is pinned to that store only', () {
    const cdn =
        'https://static.reserved.com/media/catalog/product/cache/850/a4e40ebdc3e371adff845072e1c73f37/0/6/063IM-59X-010-1-1168640_1.jpg';
    final parsed = PartnerWebResults.parse(
      results(
        products: [
          {...product(store: 'Reserved', url: reservedUrl), 'imageUrl': cdn},
        ],
      ),
    )!;
    expect(parsed.products.single.imageUrl, cdn);
    expect(PartnerWebLinkPolicy.imageUri('H&M', cdn), isNull);
    expect(
      PartnerWebLinkPolicy.imageUri(
        'Reserved',
        'https://static.reserved.com.evil.test/picture.jpg',
      ),
      isNull,
    );
  });

  test('Decathlon image CDN is pinned to that store only', () {
    const cdn =
        r'https://contents.mediadecathlon.com/p3106110/k$538c3d1e24cb56e9209cd86f2ad72b96/picture.jpg';
    expect(
      PartnerWebLinkPolicy.imageUri('Decathlon', cdn)?.host,
      'contents.mediadecathlon.com',
    );
    expect(PartnerWebLinkPolicy.imageUri('H&M', cdn), isNull);
    expect(
      PartnerWebLinkPolicy.imageUri(
        'Decathlon',
        'https://contents.mediadecathlon.com.evil.test/picture.jpg',
      ),
      isNull,
    );
  });

  testWidgets('a background shopping result hydrates once after notification', (
    tester,
  ) async {
    final app = Entry();
    app.store.chats['web-saved'] = {
      'title': 'Nákupný chat',
      'pendingTextJobId': 'web-job',
      'messages': [
        {'text': 'Pozrieš obchody?', 'isUser': true},
      ],
    };
    app.jobs['web-job'] = {...response(), 'sessionId': 'web-saved'};
    await app.mount(tester);
    const intent = StylistNotificationIntent(
      jobId: 'web-job',
      chatId: 'web-saved',
    );
    StylistNotificationIntentStore.instance.replace(intent);
    await tester.pumpAndSettle();
    StylistNotificationIntentStore.instance.replace(intent);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('partner-web-results')), findsOneWidget);
    expect(app.deleted.where((id) => id == 'web-job'), hasLength(1));
    final chat = app.store.chats['web-saved']!;
    expect(chat['pendingTextJobId'], isNull);
    expect(chat['messages'], hasLength(2));
    expect(chat['messages'].last['sourceJobId'], 'web-job');
    expect(
      chat['messages'].last['partnerWebResults']['products'].single['url'],
      hmUrl,
    );
    expect(app.requests, isEmpty);
  });
}
