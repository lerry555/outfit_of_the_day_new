import 'package:flutter/material.dart';

import '../../domain/wardrobe_v2/home_starter_readiness.dart';
import 'home_luxury_palette.dart';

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
      alignment: const Alignment(0, -.2),
      child: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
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
            const SizedBox(height: 15),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 140),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (final slot in readiness.steps)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 3),
                      child: Semantics(
                        label:
                            '${slot.label}: ${readiness.readySlots.contains(slot) ? 'pripravené' : 'chýba'}',
                        excludeSemantics: true,
                        child: Row(
                          children: [
                            Icon(
                              readiness.readySlots.contains(slot)
                                  ? Icons.check_rounded
                                  : Icons.check_box_outline_blank_rounded,
                              size: 15,
                              color: readiness.readySlots.contains(slot)
                                  ? palette.accent
                                  : palette.textSecondary,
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
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: onAdd,
              style: FilledButton.styleFrom(
                backgroundColor: palette.accent,
                foregroundColor: palette.onAccent,
                minimumSize: const Size(0, 34),
                padding: const EdgeInsets.symmetric(horizontal: 12),
                textStyle: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
                visualDensity: VisualDensity.compact,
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
