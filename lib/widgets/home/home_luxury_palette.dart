import 'package:flutter/material.dart';
import '../../app/app_appearance.dart';
import '../../app/restored_color_palettes.dart';

/// Shared luxury dark tokens for Home and related surfaces.
abstract final class HomeLuxuryPalette {
  static AppSurfacePalette of(BuildContext context) =>
      AppSurfacePalette.of(context);
  static const double horizontalPadding = 22;

  static const Color bgTop = Color(0xFF111111);
  static const Color bgMid = Color(0xFF0C0C0D);
  static const Color bgBottom = Color(0xFF080809);

  static const Color surface = Color(0xFF151517);
  static const Color surfaceSoft = Color(0xFF1B1B1F);
  static const Color surfaceElevated = Color(0xFF242329);

  static const Color textPrimary = Color(0xFFF1F0EC);
  static const Color textSecondary = Color(0xFFAAA59B);

  static const Color accent = Color(0xFFC8A36A);
  static const Color accentSoft = Color(0xFF9D7C4C);
  static const Color accentGlow = Color(0x66C8A36A);
  static const Color border = Color(0x26FFFFFF);

  /// Primary home greeting — large, editorial.
  static const TextStyle homeGreeting = TextStyle(
    color: textPrimary,
    fontSize: 36,
    fontWeight: FontWeight.w700,
    letterSpacing: -1.0,
    height: 1.06,
  );

  /// Small gold masthead above greeting.
  static const TextStyle homeGoldLabel = TextStyle(
    color: accent,
    fontSize: 12,
    fontWeight: FontWeight.w700,
    letterSpacing: 2.4,
    height: 1.2,
  );

  static TextStyle titleLarge = const TextStyle(
    color: textPrimary,
    fontSize: 26,
    fontWeight: FontWeight.w600,
    letterSpacing: -0.4,
    height: 1.15,
  );

  static TextStyle titleMedium = const TextStyle(
    color: textPrimary,
    fontSize: 18,
    fontWeight: FontWeight.w600,
    letterSpacing: -0.2,
  );

  static TextStyle labelMuted = TextStyle(
    color: textSecondary.withOpacity(0.78),
    fontSize: 12,
    fontWeight: FontWeight.w600,
    letterSpacing: 1.1,
  );

  /// Personal subtitle under greeting.
  static TextStyle homeTagline = TextStyle(
    color: textSecondary.withOpacity(0.9),
    fontSize: 16,
    height: 1.5,
    fontWeight: FontWeight.w500,
    letterSpacing: 0.15,
  );
}

/// Shared application colors. Controls follow the selected colorway without
/// tinting photos or changing the design of the wardrobe showroom.
class AppSurfacePalette {
  AppSurfacePalette._(this._colors, {required this.isLight});

  static final _palettes = <AppColorTheme, AppSurfacePalette>{};
  static final _light = AppSurfacePalette._(
    AppThemes.ivoryAtelier,
    isLight: true,
  );
  final AppColorTheme _colors;
  final bool isLight;

  static AppSurfacePalette resolve(
    AppAppearanceMode mode,
    Brightness brightness,
  ) {
    final theme = mode.originalTheme;
    if (theme != null) {
      return _palettes.putIfAbsent(
        theme,
        () => AppSurfacePalette._(theme, isLight: theme.isLight),
      );
    }
    if (mode == AppAppearanceMode.light || brightness == Brightness.light)
      return _light;
    return resolve(AppAppearanceMode.dark, Brightness.dark);
  }

  static AppSurfacePalette of(BuildContext context) => resolve(
    AppAppearance.maybeOf(context)?.mode ?? AppAppearanceMode.dark,
    MediaQuery.platformBrightnessOf(context),
  );

  Color get bgTop => _colors.bgTop;
  Color get bgMid => _colors.bgMid;
  Color get bgBottom => _colors.bgBottom;
  Color get surface => _colors.surface;
  Color get surfaceSoft => _colors.surfaceSoft;
  Color get surfaceElevated => _colors.surfaceElevated;
  Color get textPrimary => _colors.textPrimary;
  Color get textSecondary => _colors.textSecondary;
  Color get accent => _colors.accent;
  Color get accentSoft => _colors.accentSoft;
  Color get accentGlow => _colors.accentGlow;
  Color get border => _colors.border;
  Color get onAccent =>
      ThemeData.estimateBrightnessForColor(accent) == Brightness.light
      ? const Color(0xFF191512)
      : Colors.white;
  Color get scrimInk => isLight ? textPrimary : Colors.white;
  TextStyle get titleMedium =>
      HomeLuxuryPalette.titleMedium.copyWith(color: textPrimary);
  TextStyle get titleLarge =>
      HomeLuxuryPalette.titleLarge.copyWith(color: textPrimary);
  TextStyle get labelMuted =>
      HomeLuxuryPalette.labelMuted.copyWith(color: textSecondary);
  TextStyle get homeGreeting =>
      HomeLuxuryPalette.homeGreeting.copyWith(color: textPrimary);
  TextStyle get homeGoldLabel =>
      HomeLuxuryPalette.homeGoldLabel.copyWith(color: accent);
  TextStyle get homeTagline =>
      HomeLuxuryPalette.homeTagline.copyWith(color: textSecondary);
}
