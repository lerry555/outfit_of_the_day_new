import 'flexible_candidate_matrix_v2.dart';
import 'outfit_suitability_policy_v2.dart';
import 'wardrobe_item_v2.dart';
import 'wardrobe_v2_resolver.dart';

/// Home has no user-specified occasion: build an everyday outdoor outfit.
abstract final class HomeEverydayCandidatesV2 {
  static List<V2FlexibleCandidate> generate({
    required List<ResolvedWardrobeItemV2> wardrobe,
    required V2CandidateMatrixContext context,
    Set<String> rotationExcluded = const {},
    Set<String> rejectedSignatures = const {},
    bool allowReuse = false,
  }) {
    final weatherEligible = wardrobe
        .where((value) => isWeatherEligible(value.item, context))
        .toList(growable: false);

    final everyday = weatherEligible
        .where((value) => !isSportBottom(value.item))
        .toList(growable: false);
    final sportCompromise = weatherEligible
        .where((value) => !isBoot(value.item))
        .toList(growable: false);

    List<V2FlexibleCandidate> build(Iterable<ResolvedWardrobeItemV2> pool) =>
        V2FlexibleCandidateMatrix.generate(wardrobe: pool, context: context)
            .where((candidate) => candidate.outfit.completeness.coreComplete)
            .toList(growable: false);

    List<V2FlexibleCandidate> unseen(List<V2FlexibleCandidate> candidates) =>
        candidates
            .where((candidate) {
              final ids =
                  candidate.outfit.items.map((item) => item.itemId).toList()
                    ..sort();
              return !rejectedSignatures.contains(ids.join('|'));
            })
            .toList(growable: false);

    for (final pool in [everyday, sportCompromise]) {
      final strict = build(
        pool.where((item) => !rotationExcluded.contains(item.itemId)),
      );
      final fresh = unseen(strict);
      if (fresh.isNotEmpty) return fresh;
      if (!allowReuse || rotationExcluded.isEmpty) {
        if (strict.isNotEmpty) return const [];
        continue;
      }

      // Prefer changing the upper outfit over replacing solid trousers and
      // shoes with less appropriate items merely for the sake of variety.
      final retained = unseen(
        build(
          pool.where(
            (item) =>
                !rotationExcluded.contains(item.itemId) ||
                item.item.bodySlots.contains('lower_body') ||
                item.item.bodySlots.contains('feet'),
          ),
        ),
      );
      if (retained.isNotEmpty) return retained;

      final all = build(pool);
      final different = unseen(all);
      if (different.isNotEmpty) return different;
      if (all.isEmpty) continue;

      // A repeated top-ranked combination can hide valid alternatives.
      // Try omitting one previously used visible upper layer at a time.
      final previousUppers = all
          .expand((candidate) => candidate.outfit.items)
          .where(
            (value) =>
                rotationExcluded.contains(value.itemId) &&
                value.item.bodySlots.contains('upper_body'),
          )
          .map((value) => value.itemId)
          .toSet();
      for (final id in previousUppers.take(4)) {
        final alternate = unseen(
          build(pool.where((item) => item.itemId != id)),
        );
        if (alternate.isNotEmpty) return alternate;
      }

      // If an everyday outfit is possible but we have exhausted that wardrobe,
      // don't spend variety on a worse outfit. Keep the current one.
      return const [];
    }
    return const [];
  }

  static bool isWeatherEligible(
    WardrobeItemV2 item,
    V2CandidateMatrixContext context,
  ) {
    final temp = OutfitSuitabilityPolicyV2.effectiveTempC(
      tempC: context.tempC,
      feelsLikeC: context.feelsLikeC,
    );
    final type = item.canonicalType.toLowerCase();
    // Guard the pool itself, so no alternate or native fallback can
    // reintroduce a piece that does not suit the weather.
    if (temp != null &&
        temp <= 8 &&
        item.bodySlots.contains('lower_body') &&
        OutfitSuitabilityPolicyV2.isShorts(type)) {
      return false;
    }
    if (item.bodySlots.contains('feet') && temp != null) {
      final coldExposed =
          temp <= 3 ||
          (context.isRainy && temp <= 8) ||
          (context.isWindy && temp <= 7);
      if (coldExposed && isLightVentilatedFootwear(item)) return false;
    }
    return !OutfitSuitabilityPolicyV2.isPhysicallyUnsuitable(
      item,
      tempC: temp,
      seasonKey: context.seasonKey,
      isRainy: context.isRainy,
    );
  }

  static bool isLightVentilatedFootwear(WardrobeItemV2 item) {
    if (!item.bodySlots.contains('feet')) return false;
    final type = item.canonicalType.toLowerCase();
    final text = item.attributes.entries
        .where((entry) => entry.value != null && entry.value != false)
        .map((entry) => '${entry.key} ${entry.value}'.toLowerCase())
        .join(' ');
    final explicitlyVentilated = const [
      'mesh',
      'ventilat',
      'sieťkov',
    ].any((cue) => type.contains(cue) || text.contains(cue));
    if (explicitlyVentilated) return true;
    final athletic = const [
      'running',
      'training',
      'athletic',
    ].any(type.contains);
    return (athletic && item.warmth <= 4) ||
        (OutfitSuitabilityPolicyV2.isSneakerFootwear(type) && item.warmth <= 3);
  }

  static bool isSportBottom(WardrobeItemV2 item) {
    if (!item.bodySlots.contains('lower_body')) return false;
    final type = item.canonicalType.toLowerCase();
    return OutfitSuitabilityPolicyV2.isSweatOrTrackBottom(type) ||
        const [
          'running_shorts',
          'cycling_shorts',
          'training_shorts',
          'gym_shorts',
          'athletic_shorts',
          'sport_shorts',
          'sports_shorts',
          'compression_shorts',
        ].contains(type);
  }

  static bool isBoot(WardrobeItemV2 item) =>
      item.bodySlots.contains('feet') &&
      OutfitSuitabilityPolicyV2.isBootFootwear(item.canonicalType);
}
