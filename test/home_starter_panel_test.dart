import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/flexible_candidate_matrix_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_starter_readiness.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_item_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_v2_resolver.dart';
import 'package:outfitofTheDay/widgets/home/home_starter_panel.dart';

import 'home_everyday_candidates_v2_test.dart'
    show shirtA, jeans, boots, mesh, piece;
import 'home_ready_plan_test.dart' show layer;

void main() {
  const mild = V2CandidateMatrixContext(tempC: 20);
  const cold = V2CandidateMatrixContext(tempC: 2);
  final fiveTops = [
    shirtA,
    for (var i = 2; i <= 5; i++) piece('shirt-$i', 't_shirt', 'upper_body', 3),
  ];
  final chinos = piece('chinos', 'chinos', 'lower_body', 5);
  final shell = layer('jacket', 'winter_jacket', 'outer', 8);
  final minimum = [...fiveTops, jeans, chinos, boots, mesh];

  test('5 tops, 2 bottoms and 2 pairs are needed before the first outfit', () {
    final empty = HomeStarterReadiness.fromApproved([], context: mild);
    expect(empty.readySlots, isEmpty);
    expect(empty.complete, isFalse);
    for (final (missing, slot) in [
      (shirtA, HomeStarterSlot.top),
      (chinos, HomeStarterSlot.bottom),
      (mesh, HomeStarterSlot.shoes),
    ]) {
      final result = HomeStarterReadiness.fromApproved([
        ...minimum.where((item) => item.itemId != missing.itemId),
        jeans,
        boots,
        shell,
      ], context: mild);
      expect(result.complete, isFalse);
      expect(result.onlyMissing, slot);
      expect(result.count(slot), slot.minimum - 1);
    }
    final ready = HomeStarterReadiness.fromApproved(minimum, context: mild);
    expect(ready.complete, isTrue);
    expect(ready.onlyMissing, isNull);
  });

  test(
    'bottoms tagged outer by the ontology count without counting as jackets',
    () {
      ResolvedWardrobeItemV2 bottom(String id, String type, int warmth) {
        final original = piece(id, type, 'lower_body', warmth);
        return ResolvedWardrobeItemV2(
          itemId: id,
          item: WardrobeItemV2.fromMap({
            ...original.item.toMap(),
            'canonicalFamily': 'bottom',
            'layerPosition': 'outer',
          }),
          raw: original.raw,
        );
      }

      final winterMinimum = [...fiveTops, boots, mesh, shell];
      final ready = HomeStarterReadiness.fromApproved([
        ...winterMinimum,
        bottom('owner-jeans', 'jeans', 5),
        bottom('owner-chinos', 'chinos', 5),
      ], context: cold);
      expect(ready.count(HomeStarterSlot.bottom), 2);
      expect(ready.count(HomeStarterSlot.outer), 1);
      expect(ready.complete, isTrue);

      final tooCold = HomeStarterReadiness.fromApproved([
        ...winterMinimum,
        bottom('summer-one', 'denim_shorts', 2),
        bottom('summer-two', 'denim_shorts', 2),
      ], context: cold);
      expect(tooCold.count(HomeStarterSlot.bottom), 2);
      expect(tooCold.onlyMissing, HomeStarterSlot.bottom);
    },
  );

  test('weather still needs a suitable outfit and outer layer in cold', () {
    final needsJacket = HomeStarterReadiness.fromApproved(
      minimum,
      context: cold,
    );
    expect(needsJacket.onlyMissing, HomeStarterSlot.outer);
    final ready = HomeStarterReadiness.fromApproved([
      ...minimum,
      shell,
    ], context: cold);
    expect(ready.complete, isTrue);
    expect(ready.count(HomeStarterSlot.shoes), 2);
    expect(ready.count(HomeStarterSlot.top), 5);
    final needsColdShoes = HomeStarterReadiness.fromApproved([
      ...minimum.where((entry) => entry.itemId != boots.itemId),
      piece('mesh-b', 'running_shoes', 'feet', 3),
      shell,
    ], context: cold);
    expect(needsColdShoes.count(HomeStarterSlot.shoes), 2);
    expect(needsColdShoes.onlyMissing, HomeStarterSlot.shoes);
    expect(needsColdShoes.needsWeatherSuitableItem, isTrue);
  });

  test('one-piece wardrobe can qualify without separate tops or bottoms', () {
    final dresses = [
      for (var i = 1; i <= 5; i++) piece('dress-$i', 'dress', 'full_body', 3),
    ];
    final context = V2CandidateMatrixContext(tempC: 13);
    final result = HomeStarterReadiness.fromApproved([
      ...dresses,
      boots,
      piece('boots-two', 'winter_boots', 'feet', 9),
    ], context: context);
    expect(result.steps, [HomeStarterSlot.onePiece, HomeStarterSlot.shoes]);
    expect(result.complete, isTrue);
  });

  testWidgets('empty starter shows 0/5, 0/2, 0/2 and opens Add', (
    tester,
  ) async {
    var addCount = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: Center(
          child: SizedBox(
            width: 180,
            height: 238,
            child: HomeStarterPanel(
              readiness: HomeStarterReadiness.emptyPreview,
              onAdd: () => addCount++,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final message = tester.widget<Text>(
      find.byKey(const ValueKey('home_starter_message')),
    );
    expect(
      message.data,
      'Tu sa ti zobrazí outfit, keď pridáš prvé kúsky do šatníka.',
    );
    expect(message.style?.fontStyle, FontStyle.italic);
    expect(find.byType(Image), findsNothing);
    final left = tester.getTopLeft(find.text('Vrch')).dx;
    expect(tester.getTopLeft(find.text('Spodok')).dx, left);
    expect(tester.getTopLeft(find.text('Obuv')).dx, left);
    expect(find.text('0/5'), findsOneWidget);
    expect(find.text('0/2'), findsNWidgets(2));
    await tester.tap(find.text('Pridať oblečenie'));
    expect(addCount, 1);
    expect(tester.takeException(), isNull);
  });

  testWidgets('CTA tracks the actual bottom of the forecast', (tester) async {
    const conditionKey = ValueKey('evening-condition');
    double? previousBottom;
    for (final condition in ['Dážď', 'Dážď a\nsilný vietor']) {
      await tester.pumpWidget(
        MaterialApp(
          home: Center(
            child: SizedBox(
              width: 310,
              child: HomeStarterForecastLayout(
                header: const SizedBox(height: 75),
                starter: HomeStarterPanel(
                  readiness: HomeStarterReadiness.fromApproved(
                    [],
                    context: cold,
                  ),
                  onAdd: () {},
                ),
                forecast: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const SizedBox(height: 275),
                    Text(
                      condition,
                      key: conditionKey,
                      maxLines: 2,
                      style: const TextStyle(fontSize: 10, height: 1.15),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final forecastBottom = tester.getBottomRight(find.byKey(conditionKey)).dy;
      final buttonBottom = tester.getBottomRight(find.byType(FilledButton)).dy;
      expect(buttonBottom, moreOrLessEquals(forecastBottom, epsilon: .5));
      if (previousBottom != null)
        expect(buttonBottom, greaterThan(previousBottom));
      previousBottom = buttonBottom;
      expect(find.text('Vrchná vrstva'), findsOneWidget);
      expect(tester.takeException(), isNull);
    }
  });
}
