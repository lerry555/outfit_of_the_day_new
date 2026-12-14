import 'package:flutter/material.dart';

import '../../domain/wardrobe_v2/home_starter_readiness.dart';
import 'home_luxury_palette.dart';

/// The right column sets the height so the CTA aligns with the final forecast
/// line, even when a condition wraps or the text size is increased.
class HomeStarterForecastLayout extends StatelessWidget {
  const HomeStarterForecastLayout({
    super.key,
    required this.header,
    required this.starter,
    required this.forecast,
  });

  final Widget header;
  final Widget starter;
  final Widget forecast;

  @override
  Widget build(BuildContext context) => Stack(
    children: [
      Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Spacer(flex: 15),
          Expanded(flex: 7, child: forecast),
        ],
      ),
      Positioned.fill(
        child: Row(
          children: [
            Expanded(
              flex: 15,
              child: Padding(
                padding: const EdgeInsets.only(right: 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    header,
                    Expanded(child: starter),
                  ],
                ),
              ),
            ),
            const Spacer(flex: 7),
          ],
        ),
      ),
    ],
  );
}

class HomeStarterPanel extends StatelessWidget {
  const HomeStarterPanel({
    super.key,
    required this.readiness,
    required this.onAdd,
  });

  final HomeStarterReadiness readiness;
  final VoidCallback onAdd;

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final onlyShoes = readiness.onlyMissing == HomeStarterSlot.shoes;

    return Align(
      alignment: Alignment.bottomCenter,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(6, 4, 6, 0),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Flexible(
              child: SingleChildScrollView(
                primary: false,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      'Tu sa ti zobrazí outfit, keď pridáš prvé kúsky do šatníka.',
                      key: const ValueKey('home_starter_message'),
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        color: palette.textPrimary,
                        fontSize: 15,
                        height: 1.3,
                        fontStyle: FontStyle.italic,
                      ),
                    ),
                    const SizedBox(height: 12),
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 140),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          for (final slot in readiness.steps)
                            _StarterProgressRow(
                              slot: slot,
                              readiness: readiness,
                            ),
                        ],
                      ),
                    ),
                    if (readiness.needsWeatherSuitableItem) ...[
                      const SizedBox(height: 6),
                      Text(
                        'Ešte chýba vhodný kúsok na toto počasie.',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: palette.textSecondary,
                          fontSize: 12,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            const SizedBox(height: 8),
            FilledButton(
              onPressed: onAdd,
              style: FilledButton.styleFrom(
                backgroundColor: palette.accent,
                foregroundColor: palette.onAccent,
                minimumSize: const Size(0, 44),
                padding: const EdgeInsets.symmetric(horizontal: 12),
                textStyle: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                visualDensity: VisualDensity.standard,
              ),
              child: Text(
                onlyShoes ? 'Pridať obuv' : 'Pridať oblečenie',
                textAlign: TextAlign.center,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _StarterProgressRow extends StatelessWidget {
  const _StarterProgressRow({required this.slot, required this.readiness});

  final HomeStarterSlot slot;
  final HomeStarterReadiness readiness;

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final ready = readiness.isReady(slot);
    final progress = readiness.progress(slot);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Semantics(
        label:
            '${slot.label}: $progress z ${slot.minimum}'
            '${readiness.hasMinimum(slot) && !ready ? ', chýba vhodný kúsok na toto počasie' : ''}',
        excludeSemantics: true,
        child: Row(
          children: [
            Icon(
              ready
                  ? Icons.check_rounded
                  : Icons.check_box_outline_blank_rounded,
              size: 15,
              color: ready ? palette.accent : palette.textSecondary,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                slot.label,
                style: TextStyle(
                  color: palette.textPrimary,
                  fontSize: 13,
                  height: 1.15,
                ),
              ),
            ),
            const SizedBox(width: 4),
            Text(
              '$progress/${slot.minimum}',
              style: TextStyle(
                color: ready ? palette.accent : palette.textSecondary,
                fontSize: 12,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
