import 'package:flutter/material.dart';
import '../models/stylist_style_consultation.dart';
import 'home/home_luxury_palette.dart';
import 'stylist_suggested_item_card.dart';
import 'stylist_wardrobe_reference_picker.dart';

class StylistStyleConsultationCard extends StatelessWidget {
  const StylistStyleConsultationCard({
    super.key,
    required this.consultation,
    required this.items,
    this.watchItem,
    this.onItemTap,
    this.onQuickReply,
  });

  final StylistStyleConsultation consultation;
  final List<Map<String, dynamic>> items;
  final StylistWardrobeItemWatch? watchItem;
  final ValueChanged<Map<String, dynamic>>? onItemTap;
  final ValueChanged<String>? onQuickReply;

  @override
  Widget build(BuildContext context) {
    final palette = AppSurfacePalette.of(context);
    final byId = {for (final item in items) item['id']: item};
    final body = TextStyle(
      color: palette.textPrimary,
      fontSize: 14,
      height: 1.35,
    );
    final heading = body.copyWith(fontWeight: FontWeight.w700);
    Widget group(String title, List<String> ids) => Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: heading),
          const SizedBox(height: 6),
          if (ids.isEmpty)
            Text(
              'Žiadne vhodné kúsky.',
              style: body.copyWith(color: palette.textSecondary),
            )
          else
            LayoutBuilder(
              builder: (context, constraints) {
                // Four small tiles on a standard phone, never horizontal scrolling.
                final rowWidth = constraints.maxWidth
                    .clamp(0.0, 310.0)
                    .toDouble();
                final width = ((rowWidth - 18) / 4)
                    .floorToDouble()
                    .clamp(46.0, 76.0)
                    .toDouble();
                return SizedBox(
                  width: rowWidth,
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [
                      for (final id in ids)
                        if (byId[id] case final item?)
                          SizedBox(
                            width: width,
                            height: 78,
                            child: Material(
                              key: ValueKey('consultation-tile-$id'),
                              color: palette.surfaceElevated,
                              borderRadius: BorderRadius.circular(9),
                              child: InkWell(
                                borderRadius: BorderRadius.circular(9),
                                onTap: onItemTap == null
                                    ? null
                                    : () => onItemTap!(item),
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    // Only resolve the current approved catalog image from
                                    // the wardrobe, never trust an old message image URL.
                                    StylistSavedWardrobeReferenceThumbnail(
                                      key: ValueKey(id),
                                      item: {'id': id},
                                      watchItem: watchItem,
                                    ),
                                    Padding(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 2,
                                      ),
                                      child: Text(
                                        stylistReferenceLabel(item),
                                        textAlign: TextAlign.center,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        style: body.copyWith(
                                          fontSize: 9,
                                          height: 1.08,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                    ],
                  ),
                );
              },
            ),
        ],
      ),
    );
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: palette.surfaceSoft,
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(consultation.intro, style: body),
          group('Najlepšie sa hodia', consultation.bestItemIds),
          group('Dajú sa zakomponovať', consultation.compromiseItemIds),
          const SizedBox(height: 12),
          Text('Odporúčam doplniť', style: heading),
          const SizedBox(height: 4),
          Text(
            consultation.recommendedText.isEmpty
                ? 'Žiadne nevyhnutné doplnenie.'
                : consultation.recommendedText,
            style: body,
          ),
          const SizedBox(height: 12),
          Text(consultation.offerPrompt, style: body),
          if (onQuickReply != null) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: FilledButton(
                    key: const ValueKey('consultation-yes'),
                    style: FilledButton.styleFrom(
                      backgroundColor: palette.accent,
                      foregroundColor: palette.onAccent,
                    ),
                    onPressed: () => onQuickReply!('Áno'),
                    child: const Text('Áno'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton(
                    key: const ValueKey('consultation-no'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: palette.textPrimary,
                      side: BorderSide(color: palette.accent),
                    ),
                    onPressed: () => onQuickReply!('Nie'),
                    child: const Text('Nie'),
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
