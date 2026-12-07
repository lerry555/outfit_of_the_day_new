import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'restored_color_palettes.dart';

enum AppAppearanceMode {
  dark('Obsidian Gold', Icons.dark_mode_outlined, AppThemes.obsidianGold),
  forest('Emerald Luxe', Icons.park_outlined, AppThemes.emeraldLuxe),
  midnight('Midnight Blue', Icons.nights_stay_outlined, AppThemes.midnightBlue),
  crimson('Rosé Noir', Icons.local_florist_outlined, AppThemes.roseNoir),
  violet('Velvet Violet', Icons.brush_outlined, AppThemes.velvetViolet),
  copper(
    'Graphite Copper',
    Icons.auto_awesome_outlined,
    AppThemes.graphiteCopper,
  ),
  petrol('Petrol Coral', Icons.waves_outlined, AppThemes.petrolCoral),
  mint('Forest Mint', Icons.eco_outlined, AppThemes.forestMint),
  winter('Ice Aurora', Icons.ac_unit_outlined, AppThemes.iceAurora),
  autumn(
    'Autumn Ember',
    Icons.local_fire_department_outlined,
    AppThemes.autumnEmber,
  ),
  light('Svetlá', Icons.light_mode_outlined),
  system('Podľa zariadenia', Icons.brightness_auto_outlined),
  ivoryAtelier('Svetlý butik', Icons.wb_sunny_outlined, AppThemes.ivoryAtelier),
  emeraldAtelier(
    'Smaragdový salón',
    Icons.park_outlined,
    AppThemes.emeraldAtelier,
  ),
  iceAtelier('Ľadové sklo', Icons.ac_unit_outlined, AppThemes.iceAtelier);

  const AppAppearanceMode(this.label, this.icon, [this.originalTheme]);
  final String label;
  final IconData icon;
  final AppColorTheme? originalTheme;

  static const featured = [dark, ivoryAtelier, emeraldAtelier, iceAtelier];

  ThemeMode get themeMode {
    if (this == system) return ThemeMode.system;
    if (this == light || originalTheme?.isLight == true) {
      return ThemeMode.light;
    }
    return ThemeMode.dark;
  }
}

class AppAppearanceController extends ChangeNotifier {
  AppAppearanceController(this._preferences)
    : _mode = _initialMode(_preferences);

  static const preferenceKey = 'appAppearanceMode';
  static const originalPreferenceKey = 'selected_color_theme_v1';

  static AppAppearanceMode _initialMode(SharedPreferences preferences) {
    final current = preferences.getString(preferenceKey);
    for (final mode in AppAppearanceMode.values) {
      if (mode.name == current) return mode;
    }
    final original = preferences.getString(originalPreferenceKey);
    if (original != null) {
      for (final mode in AppAppearanceMode.values) {
        if (mode.originalTheme?.id == original) return mode;
      }
    }
    return AppAppearanceMode.dark;
  }

  final SharedPreferences _preferences;
  AppAppearanceMode _mode;
  AppAppearanceMode get mode => _mode;

  Future<void> select(AppAppearanceMode mode) async {
    if (_mode == mode) return;
    if (!await _preferences.setString(preferenceKey, mode.name)) {
      throw StateError('Appearance preference could not be saved.');
    }
    _mode = mode;
    notifyListeners();
  }
}

class AppAppearance extends InheritedNotifier<AppAppearanceController> {
  const AppAppearance({
    super.key,
    required AppAppearanceController controller,
    required super.child,
  }) : super(notifier: controller);

  static AppAppearanceController? maybeOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<AppAppearance>()?.notifier;
}

/// Visual tokens for transparent garments and their surrounding controls.
/// The selected appearance does not alter image bytes or choose another URL.
class WardrobeAppearance {
  const WardrobeAppearance._({
    required this.top,
    required this.middle,
    required this.bottom,
    required this.surface,
    required this.accent,
    required this.fillAccent,
    required this.spotlight,
    this.isLight = false,
    this.originalTheme,
  });

  final Color top, middle, bottom, surface, accent, fillAccent, spotlight;
  final bool isLight;
  final AppColorTheme? originalTheme;

  factory WardrobeAppearance.fromOriginal(AppColorTheme source) =>
      WardrobeAppearance._(
        top: source.bgTop,
        middle: source.bgMid,
        bottom: source.bgBottom,
        surface: source.surface,
        accent: source.accent,
        fillAccent: source.accent,
        spotlight: source.glassTint ?? source.accent,
        isLight: source.isLight,
        originalTheme: source,
      );

  static final dark = WardrobeAppearance.fromOriginal(AppThemes.obsidianGold);
  static const light = WardrobeAppearance._(
    top: Color(0xFFFAF7F1),
    middle: Color(0xFFF3ECE1),
    bottom: Color(0xFFEDE4D8),
    surface: Color(0xFFFFFBF4),
    accent: Color(0xFF785724),
    fillAccent: Color(0xFFC8A36A),
    spotlight: Color(0xFFC69B55),
    isLight: true,
  );
  static final forest = WardrobeAppearance.fromOriginal(AppThemes.emeraldLuxe);
  static final crimson = WardrobeAppearance.fromOriginal(AppThemes.roseNoir);
  static final winter = WardrobeAppearance.fromOriginal(AppThemes.iceAurora);

  static WardrobeAppearance resolve(
    AppAppearanceMode mode,
    Brightness brightness,
  ) {
    final original = mode.originalTheme;
    if (original != null) return WardrobeAppearance.fromOriginal(original);
    return mode == AppAppearanceMode.light || brightness == Brightness.light
        ? light
        : dark;
  }

  static WardrobeAppearance of(BuildContext context) => resolve(
    AppAppearance.maybeOf(context)?.mode ?? AppAppearanceMode.dark,
    MediaQuery.platformBrightnessOf(context),
  );

  Color get text => originalTheme?.textPrimary ?? const Color(0xFF26221E);
  Color get muted => originalTheme?.textSecondary ?? const Color(0xFF554B42);
  Color get faint => isLight ? const Color(0xFF685A50) : Colors.white54;
  Color get ink => isLight ? const Color(0xFF433A31) : Colors.white;
  Color get border => originalTheme?.border ?? const Color(0x31665A4B);
  Color get shade => isLight ? Colors.transparent : const Color(0x520B0B0D);
  Color get shadeBottom =>
      isLight ? Colors.transparent : const Color(0x3D09090A);
  Color get panel =>
      isLight ? Colors.white.withValues(alpha: .60) : Colors.black26;
}

class AppAppearancePicker extends StatefulWidget {
  const AppAppearancePicker({super.key});

  @override
  State<AppAppearancePicker> createState() => _AppAppearancePickerState();
}

class _AppAppearancePickerState extends State<AppAppearancePicker> {
  bool _saving = false;

  Future<void> _select(
    AppAppearanceController controller,
    AppAppearanceMode mode,
  ) async {
    if (_saving || controller.mode == mode) return;
    setState(() => _saving = true);
    try {
      await controller.select(mode);
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Vzhľad sa nepodarilo uložiť.')),
      );
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = AppAppearance.maybeOf(context);
    final palette = WardrobeAppearance.of(context);
    final otherModes = AppAppearanceMode.values.where(
      (mode) => !AppAppearanceMode.featured.contains(mode),
    );
    Widget option(AppAppearanceMode mode) {
      final preview = WardrobeAppearance.resolve(
        mode,
        MediaQuery.platformBrightnessOf(context),
      );
      final selected = controller?.mode == mode;
      return ListTile(
        leading: Container(
          width: 40,
          height: 40,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: preview.accent.withValues(alpha: .5)),
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [preview.top, preview.bottom, preview.spotlight],
              stops: const [0, .64, .65],
            ),
          ),
          child: Icon(mode.icon, size: 18, color: preview.text),
        ),
        title: Text(mode.label, style: TextStyle(color: palette.text)),
        subtitle: mode.originalTheme == null
            ? null
            : Text(
                mode.originalTheme!.description,
                style: TextStyle(color: palette.muted),
              ),
        selected: selected,
        trailing: selected
            ? Icon(Icons.check_rounded, color: palette.accent)
            : null,
        onTap: _saving || controller == null
            ? null
            : () => _select(controller, mode),
      );
    }

    return Material(
      color: palette.surface,
      borderRadius: const BorderRadius.vertical(top: Radius.circular(22)),
      child: SafeArea(
        top: false,
        child: SingleChildScrollView(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 14, 12, 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  'Vzhľad aplikácie',
                  style: TextStyle(
                    color: palette.text,
                    fontSize: 18,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 8),
                for (final mode in AppAppearanceMode.featured) option(mode),
                ExpansionTile(
                  title: Text(
                    'Ďalšie témy',
                    style: TextStyle(color: palette.text),
                  ),
                  iconColor: palette.accent,
                  collapsedIconColor: palette.muted,
                  children: otherModes.map(option).toList(growable: false),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class WardrobeThemeBackdrop extends StatelessWidget {
  const WardrobeThemeBackdrop({super.key, this.showroom = false});

  final bool showroom;

  @override
  Widget build(BuildContext context) {
    final colors = WardrobeAppearance.of(context);
    final daylight = colors.isLight ? .48 : .19;
    return DecoratedBox(
      key: const ValueKey('wardrobe-theme-backdrop'),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [colors.top, colors.middle, colors.bottom],
        ),
      ),
      child: IgnorePointer(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: showroom
                ? LinearGradient(
                    begin: const Alignment(-.92, -.60),
                    end: const Alignment(.94, .64),
                    colors: [
                      Colors.transparent,
                      Colors.white.withValues(alpha: daylight * .64),
                      Colors.transparent,
                      Colors.white.withValues(alpha: daylight),
                      Colors.transparent,
                      Colors.white.withValues(alpha: daylight * .33),
                      Colors.transparent,
                    ],
                    stops: const [0, .23, .36, .51, .65, .76, 1],
                  )
                : RadialGradient(
                    center: const Alignment(-0.1, -0.9),
                    radius: 1.08,
                    colors: [
                      colors.spotlight.withValues(
                        alpha: colors.isLight ? .07 : .16,
                      ),
                      colors.spotlight.withValues(
                        alpha: colors.isLight ? .03 : .075,
                      ),
                      colors.spotlight.withValues(alpha: 0),
                    ],
                    stops: const [0, .28, 1],
                  ),
          ),
          child: DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [colors.shade, Colors.transparent, colors.shadeBottom],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
