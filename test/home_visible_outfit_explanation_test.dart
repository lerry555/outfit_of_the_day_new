import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/outfit_generation_service.dart';
import 'package:outfitofTheDay/utils/comfort_target.dart';
import 'package:outfitofTheDay/utils/outfit_explanation.dart';
import 'package:outfitofTheDay/widgets/home/home_ai_explanation_card.dart';

OutfitPreviewItem _piece(
  OutfitWearType type,
  String label,
  String subcategory,
) {
  return OutfitPreviewItem(
    type: type,
    item: {'name': label, 'subCategoryKey': subcategory},
    label: label,
    imageUrl: null,
  );
}

OutfitExplanationResult _explain(
  OutfitPreviewItem top, {
  bool jacket = true,
  OutfitPreviewItem? middleLayer,
}) {
  return OutfitExplanationBuilder.build(
    middleLayer: middleLayer,
    preview: OutfitPreview(
      top: top,
      bottom: _piece(OutfitWearType.bottom, 'Modré rifle', 'rifle'),
      shoes: _piece(OutfitWearType.shoes, 'Zimné topánky', 'zimnatopanka'),
      outerwear: jacket
          ? _piece(OutfitWearType.outerwear, 'Zimná bunda', 'zimnabunda')
          : null,
    ),
    comfortWeather: const ComfortWeatherInput(
      mainTempC: 3,
      morningTempC: 0,
      afternoonTempC: 3,
      eveningTempC: -1,
    ),
    weatherSnap: const OutfitWeatherSnapshot(
      tempC: 3,
      isRainy: false,
      isWindy: false,
      seasonKey: 'zim',
    ),
  );
}

void main() {
  final tee = _piece(OutfitWearType.top, 'Čierne tričko', 'tricko');
  final hoodie = _piece(OutfitWearType.top, 'Sivá mikina', 'mikina');

  test('cold-weather explanation follows the actual top and jacket', () {
    final withHoodie = _explain(hoodie);
    final withTee = _explain(tee);
    expect(withHoodie.narrative, contains('sivá mikina'));
    expect(withTee.narrative, isNot(contains('mikina')));
    final top = withTee.items.firstWhere(
      (item) => item.kind == OutfitExplanationKind.top,
    );
    expect(top.description, contains('pod bundou'));
    expect(top.description, contains('zváž ešte teplejšiu medzivrstvu'));
    final noJacket = _explain(tee, jacket: false).items.first;
    expect(noJacket.description, contains('samotné tričko'));
    expect(noJacket.description, isNot(contains('pod bundou')));
  });

  testWidgets('explanation detail matches the outfit after the top changes', (
    tester,
  ) async {
    Future<void> showCard(OutfitPreviewItem top) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: HomeAiExplanationCard(explanations: _explain(top)),
          ),
        ),
      );
      await tester.tap(find.byType(HomeAiExplanationCard));
      await tester.pumpAndSettle();
    }

    await showCard(hoodie);
    expect(find.textContaining('sivá mikina'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.close_rounded));
    await tester.pumpAndSettle();
    await showCard(tee);
    expect(find.textContaining('čierne tričko'), findsOneWidget);
    expect(find.textContaining('sivá mikina'), findsNothing);
  });

  test(
    'selected hoodie is explained between tee and jacket with a tile hint',
    () {
      final result = _explain(tee, middleLayer: hoodie);
      final layer = result.items.singleWhere(
        (item) => item.kind == OutfitExplanationKind.midLayer,
      );
      expect(layer.title, 'Sivá mikina');
      expect(result.narrative, contains('Sivá mikina je medzivrstva'));
      expect(result.narrative, contains('ráno okolo 0 °C'));
      expect(result.narrative, contains('večer okolo -1 °C'));
      final hints = result.optionalTileHints;
      expect(
        hints.singleWhere((hint) => hint.wearTypeKey == 'midLayer').title,
        layer.title,
      );
      expect(result.items.first.description, contains('pod medzivrstvou'));
      expect(result.items.first.description, isNot(contains('zváž ešte')));
    },
  );
}
