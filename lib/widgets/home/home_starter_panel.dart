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
    final missing = readiness.onlyMissing;
    final onlyShoes = missing == HomeStarterSlot.shoes;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 2),
      child: Column(
        children: [
          Text(
            'Ukážkový outfit',
            style: TextStyle(
              color: palette.accent,
              fontSize: 11,
              fontStyle: FontStyle.italic,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 4),
          Expanded(
            child: Image.asset(
              'assets/home/first_outfit.webp',
              width: double.infinity,
              fit: BoxFit.contain,
              cacheWidth: 480,
              excludeFromSemantics: true,
            ),
          ),
          const SizedBox(height: 4),
          Flexible(
            flex: 0,
            child: Text(
              onlyShoes ? 'Už len obuv' : 'Pridaj prvé kúsky',
              textAlign: TextAlign.center,
              maxLines: 2,
              style: TextStyle(
                color: palette.textPrimary,
                fontSize: 15,
                fontWeight: FontWeight.w600,
                height: 1.15,
              ),
            ),
          ),
          const SizedBox(height: 4),
          for (final slot in readiness.steps)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 1.5),
              child: Semantics(
                label:
                    '${slot.label}: ${readiness.readySlots.contains(slot) ? 'pripravené' : 'chýba'}',
                excludeSemantics: true,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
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
                    Flexible(
                      child: Text(
                        slot.label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: palette.textPrimary,
                          fontSize: 12,
                          height: 1.1,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 3),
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
    );
  }
}
