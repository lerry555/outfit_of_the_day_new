import 'package:flutter/material.dart';

import '../../utils/home_user_facing_reason.dart';
import '../../utils/outfit_explanation.dart';
import 'home_glass_surface.dart';
import 'home_luxury_palette.dart';
import 'home_outfit_explanation_sheet.dart';

class HomeAiExplanationCard extends StatelessWidget {
  const HomeAiExplanationCard({super.key, required this.explanations});

  final OutfitExplanationResult explanations;

  String get _teaser {
    return HomeUserFacingReason.forDisplay(explanations.teaser) ??
        'Vysvetlenie zatiaľ nie je dostupné.';
  }

  @override
  Widget build(BuildContext context) {
    final subtitleColor = AppSurfacePalette.of(
      context,
    ).textSecondary.withOpacity(0.84);

    return Material(
      color: Colors.transparent,
      child: InkWell(
        onTap: explanations.narrative.trim().isEmpty
            ? null
            : () => HomeOutfitExplanationSheet.show(
                context,
                narrative: explanations.narrative,
              ),
        borderRadius: BorderRadius.circular(20),
        splashColor: AppSurfacePalette.of(context).accent.withOpacity(0.06),
        highlightColor: AppSurfacePalette.of(context).accent.withOpacity(0.03),
        child: HomeGlassSurface(
          borderRadius: 20,
          blurSigma: 18,
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
          child: Row(
            children: [
              Text(
                '💡',
                style: TextStyle(
                  fontSize: 16,
                  color: AppSurfacePalette.of(context).accent.withOpacity(0.95),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Prečo tento outfit?',
                      style: TextStyle(
                        color: AppSurfacePalette.of(context).textPrimary,
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                        letterSpacing: -0.25,
                      ),
                    ),
                    const SizedBox(height: 5),
                    Text(
                      _teaser,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: subtitleColor,
                        fontSize: 12.4,
                        fontWeight: FontWeight.w500,
                        letterSpacing: 0.02,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Icon(
                Icons.chevron_right_rounded,
                color: AppSurfacePalette.of(
                  context,
                ).textSecondary.withOpacity(0.86),
                size: 22,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
