import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/wardrobe_view_preference.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  const tabs = ['Oblečenie', 'Obuv', 'Doplnky'];

  Widget wardrobe() => MaterialApp(
    home: DefaultTabController(
      length: tabs.length,
      child: Scaffold(
        appBar: AppBar(
          bottom: TabBar(tabs: [for (final tab in tabs) Tab(text: tab)]),
        ),
        body: WardrobeViewPreference(
          builder: (_, showGrid, toggleView) => TabBarView(
            children: [
              for (final tab in tabs)
                Center(
                  child: TextButton(
                    onPressed: toggleView,
                    child: Text('$tab: ${showGrid ? "mriežka" : "karusel"}'),
                  ),
                ),
            ],
          ),
        ),
      ),
    ),
  );

  testWidgets('one explicit layout choice follows every wardrobe tab', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(wardrobe());
    await tester.pumpAndSettle();
    await tester.tap(find.text('Oblečenie: karusel'));
    await tester.pumpAndSettle();
    for (final tab in tabs) {
      await tester.tap(find.text(tab));
      await tester.pumpAndSettle();
      expect(find.text('$tab: mriežka').hitTestable(), findsOneWidget);
    }

    await tester.tap(find.text('Doplnky: mriežka'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Oblečenie'));
    await tester.pumpAndSettle();
    expect(find.text('Oblečenie: karusel').hitTestable(), findsOneWidget);
  });

  testWidgets('the last choice survives closing and reopening Wardrobe', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    for (final old in ['karusel', 'mriežka']) {
      await tester.pumpWidget(wardrobe());
      await tester.pumpAndSettle();
      final toggle = find.text('Oblečenie: $old');
      expect(toggle, findsOneWidget);
      await tester.tap(toggle);
      await tester.pumpAndSettle();
      await tester.pumpWidget(const SizedBox.shrink());
    }
    await tester.pumpWidget(wardrobe());
    await tester.pumpAndSettle();
    expect(find.text('Oblečenie: karusel'), findsOneWidget);
  });
}
