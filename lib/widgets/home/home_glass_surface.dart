import 'package:flutter/material.dart';

import 'home_luxury_palette.dart';

/// Frosted glass panel with gold hairline border.
class HomeGlassSurface extends StatelessWidget {
  const HomeGlassSurface({
    super.key,
    required this.child,
    this.borderRadius = 20,
    this.padding,
    this.blurSigma = 14,
  });

  final Widget child;
  final double borderRadius;
  final EdgeInsetsGeometry? padding;
  final double blurSigma;

  @override
  Widget build(BuildContext context) {
    final r = BorderRadius.circular(borderRadius);
    return ClipRRect(
      borderRadius: r,
      child: Container(
        padding: padding,
        decoration: BoxDecoration(
          borderRadius: r,
          border: Border.all(color: AppSurfacePalette.of(context).border),
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              AppSurfacePalette.of(context).surfaceSoft.withOpacity(0.52),
              AppSurfacePalette.of(context).surface.withOpacity(0.38),
              AppSurfacePalette.of(context).bgMid.withOpacity(0.42),
            ],
          ),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(
                alpha: AppSurfacePalette.of(context).isLight ? .08 : .35,
              ),
              blurRadius: 24,
              offset: const Offset(0, 14),
            ),
            BoxShadow(
              color: AppSurfacePalette.of(context).accent.withOpacity(0.06),
              blurRadius: 28,
              spreadRadius: -4,
            ),
          ],
        ),
        child: child,
      ),
    );
  }
}
