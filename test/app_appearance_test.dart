import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/app/app_appearance.dart';
import 'package:outfitofTheDay/widgets/wardrobe_arc_cover_flow.dart';
import 'package:shared_preferences/shared_preferences.dart';

List<Color> _background(WidgetTester tester) {
  final box = tester.widget<DecoratedBox>(
    find.byKey(const ValueKey('wardrobe-theme-backdrop')),
  );
  return ((box.decoration as BoxDecoration).gradient as LinearGradient).colors;
}

void main() {
  testWidgets('settings switch the open wardrobe and persist across restart', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final controller = AppAppearanceController(prefs);
    final wardrobe = MaterialApp(
      home: Scaffold(
        body: Stack(
          children: [
            const Positioned.fill(child: WardrobeThemeBackdrop()),
            const Positioned.fill(
              child: WardrobeArcCoverFlow(items: [], resetKey: 'appearance'),
            ),
            Align(
              alignment: Alignment.topCenter,
              child: Builder(
                builder: (context) => TextButton(
                  onPressed: () => showModalBottomSheet<void>(
                    context: context,
                    builder: (_) => const AppAppearancePicker(),
                  ),
                  child: const Text('Open picker'),
                ),
              ),
            ),
          ],
        ),
      ),
    );

    await tester.pumpWidget(
      AppAppearance(controller: controller, child: wardrobe),
    );
    expect(_background(tester).last, WardrobeAppearance.dark.bottom);
    await tester.tap(find.text('Open picker'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Svetlá'));
    await tester.pumpAndSettle();
    expect(prefs.getString(AppAppearanceController.preferenceKey), 'light');
    expect(_background(tester).last, WardrobeAppearance.light.bottom);
    expect(
      tester
          .widget<Text>(find.text('V tejto kategórii zatiaľ nič nemáš.'))
          .style!
          .color,
      WardrobeAppearance.light.muted,
    );
    await tester.tapAt(const Offset(15, 25));
    await tester.pumpAndSettle();
    await tester.pumpWidget(
      AppAppearance(
        controller: AppAppearanceController(prefs),
        child: wardrobe,
      ),
    );
    expect(_background(tester).last, WardrobeAppearance.light.bottom);
    expect(tester.takeException(), isNull);
  });

  testWidgets('device mode follows changes to system brightness', (
    tester,
  ) async {
    tester.binding.platformDispatcher.platformBrightnessTestValue =
        Brightness.dark;
    addTearDown(
      tester.binding.platformDispatcher.clearPlatformBrightnessTestValue,
    );
    SharedPreferences.setMockInitialValues({
      AppAppearanceController.preferenceKey: 'system',
    });
    final controller = AppAppearanceController(
      await SharedPreferences.getInstance(),
    );
    await tester.pumpWidget(
      AppAppearance(
        controller: controller,
        child: const MaterialApp(home: Scaffold(body: WardrobeThemeBackdrop())),
      ),
    );
    expect(_background(tester).last, WardrobeAppearance.dark.bottom);
    tester.binding.platformDispatcher.platformBrightnessTestValue =
        Brightness.light;
    await tester.pumpAndSettle();
    expect(_background(tester).last, WardrobeAppearance.light.bottom);
  });
}
