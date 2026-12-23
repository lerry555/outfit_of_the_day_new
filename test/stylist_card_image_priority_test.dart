import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/utils/stylist_card_image_priority.dart';
import 'package:outfitofTheDay/widgets/stylist_suggested_item_card.dart';

const _source = 'wardrobe/account/source.jpg';
const _path = 'wardrobe_ai_candidates/account/shirt/q/out.png';

void main() {
  test('presentation sorts upper layers before outer leg or shoe metadata', () {
    final shuffled = <Map<String,dynamic>>[
      {'id':'pants','canonicalType':'jeans','bodySlots':['lower_body'],'layerPosition':'outer'},
      {'id':'shoe','canonicalType':'boots','bodySlots':['feet'],'layerPosition':'outer'},
      {'id':'tee','canonicalType':'t_shirt','bodySlots':['upper_body'],'layerPosition':'base'},
      {'id':'hood','canonicalType':'hoodie','bodySlots':['upper_body'],'layerPosition':'mid'},
      {'id':'jacket','canonicalType':'winter_jacket','bodySlots':['upper_body'],'layerPosition':'outer'},
    ];
    expect(sortStylistDisplayItems(shuffled).map((x)=>x['id']), ['jacket','hood','tee','pants','shoe']);
    expect(shuffled.first['id'],'pants');
  });
  test('Stylist prefers the approved catalog cutout over all old photos', () {
    final item = <String, dynamic>{
      '__id': 'shirt',
      'storagePath': _source,
      'cutoutImageUrl': 'https://example.test/old-original-cutout.png',
      'productImageUrl': 'https://example.test/old-product.png',
      'catalogPhoto': {
        'state': 'APPROVED',
        'displayEligible': true,
        'sourceOwnerId': 'account',
        'sourceStoragePath': _source,
        'sourceSha256': '1' * 64,
        'candidateStoragePath': _path,
        'candidateSha256': '2' * 64,
        'candidateImageUrl': 'https://example.test/final.png',
        'cutoutVersion': 'contrast-v2',
        'catalogInputSha256': '3' * 64,
        'validation': {
          'overallVerdict': 'PASS',
          'catalogQualityVerdict': 'PASS',
          'practicalRecognizabilityVerdict': 'ACCEPT',
        },
      },
    };
    final photo = stylistApprovedCatalogImage(item);
    expect(photo?.url, 'https://example.test/final.png');
    expect(photo?.storagePath, _path);
    (item['catalogPhoto'] as Map)['displayEligible'] = false;
    expect(stylistApprovedCatalogImage(item), isNull);
  });

  test(
    'Stylist card never substitutes a plain cutout or uploaded original',
    () {
      expect(
        stylistApprovedCatalogImage({
          'imageUrl': 'https://example.test/person.jpg',
          'originalImageUrl': 'https://example.test/person.jpg',
          'cutoutImageUrl': 'https://example.test/person-cutout.png',
          'productImageUrl': 'https://example.test/person-cutout.png',
          'processing': {'product': 'done'},
        }),
        isNull,
      );
    },
  );

  testWidgets(
    'outfit items stack without repeating reasons below the shared chat reply',
    (tester) async {
      final lookedUp = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StylistSuggestedOutfitList(
              watchWardrobeItem: (id) {
                lookedUp.add(id);
                return Stream.value(null);
              },
              items: const [
                {
                  'id': 'jacket',
                  'name': 'Sako',
                  'stylistSelectionReason': 'Dodá outfitu formálnejší tón.',
                },
                {
                  'id': 'shoes',
                  'name': 'Poltopánky',
                  'stylistSelectionReason': 'Ladia so sakom.',
                },
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(lookedUp, ['jacket', 'shoes']);
      final jacket = find.widgetWithText(StylistSuggestedItemCard, 'Sako');
      final shoes = find.widgetWithText(StylistSuggestedItemCard, 'Poltopánky');
      expect(
        tester.getRect(jacket).bottom,
        lessThan(tester.getRect(shoes).top),
      );
      expect(find.byType(Divider), findsOneWidget);
      final list = find.byType(StylistSuggestedOutfitList);
      expect(
        find.descendant(
          of: find.byType(StylistSuggestedItemCard),
          matching: find.byType(DecoratedBox),
        ),
        findsNothing,
      );
      final ink = tester.widgetList<InkWell>(find.descendant(of: list, matching: find.byType(InkWell)));
      expect(ink.every((widget) => widget.onTap == null), isTrue);
      expect(find.text('Ladia so sakom.'), findsNothing);
      expect(find.textContaining('Dod'), findsNothing);
      expect(find.byType(Image), findsNothing);
    },
  );

  testWidgets('a longer compromise stays readable on a narrow phone', (
    tester,
  ) async {
    const warning =
        'Na mokrú trasu sa tieto topánky nehodia. Zo šatníka sú najbližšia dostupná voľba.';
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MediaQuery(
            data: const MediaQueryData(textScaler: TextScaler.linear(1.5)),
            child: Center(
              child: SizedBox(
                width: 270,
                child: StylistSuggestedOutfitList(
                  showItemReasons: true,
                  items: const [
                    {
                      'name': 'Čierne členkové topánky',
                      'stylistSelectionReason': warning,
                    },
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
    final explanation = find.text(warning);
    final photo = find.byIcon(Icons.checkroom_outlined);
    expect(tester.takeException(), isNull);
    expect(tester.widget<Text>(explanation).maxLines, isNull);
    expect(
      tester.getRect(explanation).left,
      greaterThan(tester.getRect(photo).right),
    );
    expect(
      tester.getRect(explanation).right,
      lessThanOrEqualTo(
        tester.getRect(find.byType(StylistSuggestedItemCard)).right,
      ),
    );
  });
}
