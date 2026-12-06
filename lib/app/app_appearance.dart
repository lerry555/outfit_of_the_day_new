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
  system('Podľa zariadenia', Icons.brightness_auto_outlined);

  const AppAppearanceMode(this.label, this.icon, [this.originalTheme]);
  final String label;
  final IconData icon;
  final AppColorTheme? originalTheme;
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
        spotlight: source.accent,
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

/// An inexpensive, non-interactive light behind a verified transparent photo.
/// It never samples its alpha or modifies the garment image.
class WardrobeGarmentSpotlight extends StatelessWidget {
  const WardrobeGarmentSpotlight({super.key, required this.strength});

  final double strength;

  @override
  Widget build(BuildContext context) {
    final theme = WardrobeAppearance.of(context);
    final intensity =
        strength.clamp(0.0, 1.0).toDouble() * (theme.isLight ? .24 : .34);
    return IgnorePointer(
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: RadialGradient(
            radius: .68,
            colors: [
              theme.spotlight.withValues(alpha: intensity),
              theme.spotlight.withValues(alpha: intensity * .45),
              theme.spotlight.withValues(alpha: 0),
            ],
            stops: const [0, .51, 1],
          ),
        ),
      ),
    );
  }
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
                for (final mode in AppAppearanceMode.values)
                  ListTile(
                    leading: Icon(
                      mode.icon,
                      color: WardrobeAppearance.resolve(
                        mode,
                        MediaQuery.platformBrightnessOf(context),
                      ).spotlight,
                    ),
                    title: Text(
                      mode.label,
                      style: TextStyle(color: palette.text),
                    ),
                    subtitle: mode.originalTheme == null
                        ? null
                        : Text(
                            mode.originalTheme!.description,
                            style: TextStyle(color: palette.muted),
                          ),
                    selected: controller?.mode == mode,
                    trailing: controller?.mode == mode
                        ? Icon(Icons.check_rounded, color: palette.accent)
                        : null,
                    onTap: _saving || controller == null
                        ? null
                        : () => _select(controller, mode),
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
  const WardrobeThemeBackdrop({super.key});

  @override
  Widget build(BuildContext context) {
    final colors = WardrobeAppearance.of(context);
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
            gradient: RadialGradient(
              center: const Alignment(-0.1, -0.9),
              radius: 1.08,
              colors: [
                colors.spotlight.withValues(alpha: colors.isLight ? .07 : .16),
                colors.spotlight.withValues(alpha: colors.isLight ? .03 : .075),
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
