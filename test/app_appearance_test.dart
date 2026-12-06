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
    await tester.ensureVisible(find.text('Svetlá'));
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
  testWidgets('colour themes change both the wardrobe and the garment light', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({
      AppAppearanceController.preferenceKey: 'forest',
    });
    final preferences = await SharedPreferences.getInstance();
    final controller = AppAppearanceController(preferences);
    await tester.pumpWidget(
      AppAppearance(
        controller: controller,
        child: const MaterialApp(
          home: Scaffold(
            body: Stack(
              children: [
                Positioned.fill(child: WardrobeThemeBackdrop()),
                Positioned.fill(child: WardrobeGarmentSpotlight(strength: 1)),
              ],
            ),
          ),
        ),
      ),
    );
    for (final (mode, palette) in [
      (AppAppearanceMode.forest, WardrobeAppearance.forest),
      (AppAppearanceMode.crimson, WardrobeAppearance.crimson),
      (AppAppearanceMode.winter, WardrobeAppearance.winter),
    ]) {
      await controller.select(mode);
      await tester.pumpAndSettle();
      expect(_background(tester).last, palette.bottom);
      final light = tester.widget<DecoratedBox>(
        find.descendant(
          of: find.byType(WardrobeGarmentSpotlight),
          matching: find.byType(DecoratedBox),
        ),
      );
      final colors =
          ((light.decoration as BoxDecoration).gradient as RadialGradient)
              .colors;
      expect(colors.first.withValues(alpha: 1), palette.spotlight);
      expect(colors.last.a, 0);
      expect(
        preferences.getString(AppAppearanceController.preferenceKey),
        mode.name,
      );
    }
  });
  test(
    'restores all original theme IDs and the previously saved selection',
    () async {
      const ids = [
        'obsidian_gold',
        'emerald_luxe',
        'midnight_blue',
        'rose_noir',
        'velvet_violet',
        'graphite_copper',
        'petrol_coral',
        'forest_mint',
        'ice_aurora',
        'autumn_ember',
      ];
      expect(
        AppAppearanceMode.values
            .map((mode) => mode.originalTheme?.id)
            .whereType<String>(),
        ids,
      );
      SharedPreferences.setMockInitialValues({
        AppAppearanceController.originalPreferenceKey: 'ice_aurora',
      });
      final preferences = await SharedPreferences.getInstance();
      final controller = AppAppearanceController(preferences);
      expect(controller.mode, AppAppearanceMode.winter);
      expect(WardrobeAppearance.winter.bottom, const Color(0xFF020B1A));
      await controller.select(AppAppearanceMode.crimson);
      expect(
        AppAppearanceController(preferences).mode,
        AppAppearanceMode.crimson,
      );
    },
  );
}
