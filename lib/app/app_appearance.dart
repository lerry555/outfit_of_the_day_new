import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

enum AppAppearanceMode {
  dark('Tmavá', Icons.dark_mode_outlined),
  light('Svetlá', Icons.light_mode_outlined),
  system('Podľa zariadenia', Icons.brightness_auto_outlined);

  const AppAppearanceMode(this.label, this.icon);
  final String label;
  final IconData icon;
}

class AppAppearanceController extends ChangeNotifier {
  AppAppearanceController(this._preferences)
    : _mode = AppAppearanceMode.values.firstWhere(
        (mode) => mode.name == _preferences.getString(preferenceKey),
        orElse: () => AppAppearanceMode.dark,
      );

  static const preferenceKey = 'appAppearanceMode';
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
  const WardrobeAppearance._(this.isLight);
  final bool isLight;
  static const dark = WardrobeAppearance._(false);
  static const light = WardrobeAppearance._(true);

  static WardrobeAppearance of(BuildContext context) {
    final mode = AppAppearance.maybeOf(context)?.mode ?? AppAppearanceMode.dark;
    return switch (mode) {
      AppAppearanceMode.dark => dark,
      AppAppearanceMode.light => light,
      AppAppearanceMode.system =>
        MediaQuery.platformBrightnessOf(context) == Brightness.light
            ? light
            : dark,
    };
  }

  Color get top => isLight ? const Color(0xFFFAF7F1) : const Color(0xFF111111);
  Color get middle =>
      isLight ? const Color(0xFFF3ECE1) : const Color(0xFF0C0C0D);
  Color get bottom =>
      isLight ? const Color(0xFFEDE4D8) : const Color(0xFF080809);
  Color get surface =>
      isLight ? const Color(0xFFFFFBF4) : const Color(0xFF121212);
  Color get text => isLight ? const Color(0xFF26221E) : Colors.white;
  Color get muted => isLight ? const Color(0xFF554B42) : Colors.white70;
  Color get faint => isLight ? const Color(0xFF685A50) : Colors.white54;
  Color get ink => isLight ? const Color(0xFF433A31) : Colors.white;
  Color get border => isLight ? const Color(0x31665A4B) : Colors.white10;
  Color get accent =>
      isLight ? const Color(0xFF785724) : const Color(0xFFC8A36A);
  Color get fillAccent => const Color(0xFFC8A36A);
  Color get glow => isLight ? const Color(0x1AC8A36A) : const Color(0x66C8A36A);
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
    return Material(
      color: palette.surface,
      borderRadius: const BorderRadius.vertical(top: Radius.circular(22)),
      child: SafeArea(
        top: false,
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
                  leading: Icon(mode.icon, color: palette.accent),
                  title: Text(
                    mode.label,
                    style: TextStyle(color: palette.text),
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
                colors.glow.withValues(alpha: .22 * colors.glow.a / .4),
                colors.glow.withValues(alpha: .10 * colors.glow.a / .4),
                Colors.transparent,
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
