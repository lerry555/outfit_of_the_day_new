import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/wardrobe_search.dart';

void main() {
  const fieldKey = ValueKey('wardrobe-search-field');
  const chipKey = ValueKey('wardrobe-active-search-filter');

  Widget host() {
    var query = '';
    return MaterialApp(
      home: StatefulBuilder(
        builder: (context, setState) => Scaffold(
          body: Column(
            children: [
              IconButton(
                tooltip: 'Hľadať',
                onPressed: () async {
                  final value = await showWardrobeSearch(context, query);
                  if (context.mounted) setState(() => query = value);
                },
                icon: const Icon(Icons.search),
              ),
              WardrobeSearchChip(
                query: query,
                onClear: () => setState(() => query = ''),
              ),
              if (query.isEmpty || query == 'červené')
                const Text('Červené tričko'),
              if (query.isEmpty) const Text('Modré tričko'),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> startSearch(WidgetTester tester, String query) async {
    await tester.tap(find.byTooltip('Hľadať'));
    await tester.pumpAndSettle();
    expect(tester.testTextInput.isVisible, isTrue);
    await tester.enterText(find.byKey(fieldKey), query);
  }

  void expectFiltered(WidgetTester tester) {
    expect(find.byKey(fieldKey), findsNothing);
    expect(find.byType(BottomSheet), findsNothing);
    expect(tester.testTextInput.isVisible, isFalse);
    expect(find.byKey(chipKey), findsOneWidget);
    expect(find.text('Červené tričko'), findsOneWidget);
    expect(find.text('Modré tričko'), findsNothing);
  }

  testWidgets('keyboard Done applies search and the chip clears it', (
    tester,
  ) async {
    await tester.pumpWidget(host());
    await startSearch(tester, ' červené ');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expectFiltered(tester);
    await tester.tap(find.byTooltip('Zrušiť filter: červené'));
    await tester.pumpAndSettle();
    expect(find.byKey(chipKey), findsNothing);
    expect(find.text('Modré tričko'), findsOneWidget);
  });

  testWidgets('tapping outside closes the only route and applies the draft', (
    tester,
  ) async {
    await tester.pumpWidget(host());
    await startSearch(tester, 'červené');
    await tester.tapAt(const Offset(20, 350));
    await tester.pumpAndSettle();
    expectFiltered(tester);
    await tester.tap(find.byTooltip('Hľadať'));
    await tester.pumpAndSettle();
    final editable = tester.widget<EditableText>(find.byType(EditableText));
    expect(editable.controller.text, 'červené');
  });

  testWidgets('visible check mark applies the same search', (tester) async {
    await tester.pumpWidget(host());
    await startSearch(tester, 'červené');
    await tester.tap(find.byTooltip('Zobraziť výsledky'));
    await tester.pumpAndSettle();
    expectFiltered(tester);
  });
}
