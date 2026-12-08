import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/flexible_candidate_matrix_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_starter_readiness.dart';
import 'package:outfitofTheDay/widgets/home/home_starter_panel.dart';

import 'home_everyday_candidates_v2_test.dart'
    show shirtA, jeans, boots, mesh, piece;
import 'home_ready_plan_test.dart' show layer;

void main() {
  test(
    'readiness requires all needed wardrobe roles and adapts to weather',
    () {
      const mild = V2CandidateMatrixContext(tempC: 20);
      const cold = V2CandidateMatrixContext(tempC: 2);
      expect(
        HomeStarterReadiness.fromApproved([], context: mild).readySlots,
        isEmpty,
      );
      expect(
        HomeStarterReadiness.fromApproved([
          shirtA,
          jeans,
        ], context: mild).onlyMissing,
        HomeStarterSlot.shoes,
      );
      expect(
        HomeStarterReadiness.fromApproved([
          shirtA,
          jeans,
          mesh,
        ], context: mild).complete,
        isTrue,
      );
      final chilly = HomeStarterReadiness.fromApproved([
        shirtA,
        jeans,
        boots,
        mesh,
      ], context: cold);
      expect(chilly.onlyMissing, HomeStarterSlot.outer);
      final shell = layer('jacket', 'winter_jacket', 'outer', 8);
      expect(
        HomeStarterReadiness.fromApproved([
          shirtA,
          jeans,
          boots,
          shell,
        ], context: cold).complete,
        isTrue,
      );
      expect(
        HomeStarterReadiness.fromApproved([
          shirtA,
          jeans,
          mesh,
          shell,
        ], context: cold).onlyMissing,
        HomeStarterSlot.shoes,
      );
    },
  );

  test(
    'a dress and suitable shoes do not require a separate top or bottom',
    () {
      final dress = piece('dress', 'dress', 'full_body', 3);
      final result = HomeStarterReadiness.fromApproved([
        dress,
        boots,
      ], context: const V2CandidateMatrixContext(tempC: 13));
      expect(result.steps, [HomeStarterSlot.onePiece, HomeStarterSlot.shoes]);
      expect(result.complete, isTrue);
    },
  );

  testWidgets('empty starter shows the real alpha asset and opens Add', (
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
    expect(find.text('Ukážkový outfit'), findsOneWidget);
    expect(find.text('Pridaj prvé kúsky'), findsOneWidget);
    expect(find.byType(Image), findsOneWidget);
    for (final label in ['Vrch', 'Spodok', 'Obuv']) {
      expect(find.text(label), findsOneWidget);
    }
    await tester.tap(find.text('Pridať oblečenie'));
    expect(addCount, 1);
    expect(tester.takeException(), isNull);
  });
}
