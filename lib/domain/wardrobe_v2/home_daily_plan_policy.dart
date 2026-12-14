import 'flexible_candidate_matrix_v2.dart';
import 'home_everyday_candidates_v2.dart';
import 'outfit_suitability_policy_v2.dart';
import 'wardrobe_item_v2.dart';
import 'wardrobe_v2_resolver.dart';

enum HomeForecastChange { rain, wind, colder, warmer }

abstract final class HomeDailyPlanPolicy {
  static DateTime day(DateTime date, [int offset = 0]) =>
      DateTime(date.year, date.month, date.day + offset);

  static List<DateTime> window(DateTime date) => [
    for (var index = 0; index < 3; index++) day(date, index),
  ];

  // The fifth day after use is the first eligible day (Mon -> Sat).
  static const teeRepeatInterval = 5;
  static const teeHistoryDays = 6;
  static const layerHistoryDays = 2;

  static List<DateTime> recentDates(DateTime date) => [
    for (var offset = 1; offset <= teeHistoryDays; offset++) day(date, -offset),
  ];

  static Iterable<DateTime> teeRestDates(DateTime date) sync* {
    for (var offset = 1; offset < teeRepeatInterval; offset++) {
      yield day(date, -offset);
      yield day(date, offset);
    }
  }

  static String? rotationLayer(String position) => switch (position) {
    'mid' => 'mid',
    'outer' || 'shell' => 'outer',
    _ => null,
  };

  static bool isTee(String type) => const {
    't_shirt',
    'tshirt',
    'v_neck_t_shirt',
    'long_sleeve_t_shirt',
    'graphic_t_shirt',
    'henley_t_shirt',
  }.contains(type.toLowerCase());

  static HomeForecastChange? forecastChange({
    required int beforeC,
    required int latestC,
    required bool beforeRain,
    required bool latestRain,
    required bool beforeWind,
    required bool latestWind,
  }) {
    if (!beforeRain && latestRain) return HomeForecastChange.rain;
    if (!beforeWind && latestWind) return HomeForecastChange.wind;
    if (beforeC - latestC >= 4) return HomeForecastChange.colder;
    if (latestC - beforeC >= 4) return HomeForecastChange.warmer;
    return null;
  }

  static String signature(Iterable<String> ids) =>
      (ids.toList()..sort()).join('|');

  /// Use the normal outfit validator as a final check on exactly the model's
  /// choices. Do not silently drop, replace or add an ID from its answer.
  static V2FlexibleCandidate? validateExactSelection({
    required List<String> proposed,
    required List<ResolvedWardrobeItemV2> wardrobe,
    required V2CandidateMatrixContext context,
    Set<String> excluded = const {},
    Set<String> rejectedSignatures = const {},
  }) {
    final ids = proposed.toSet();
    if (ids.length != proposed.length ||
        ids.length < 2 ||
        ids.any(excluded.contains) ||
        rejectedSignatures.contains(signature(ids))) {
      return null;
    }
    final chosen = wardrobe.where((item) => ids.contains(item.itemId)).toList();
    if (chosen.length != ids.length ||
        !HomeEverydayCandidatesV2.acceptsLayers(
          chosen.map((item) => item.item),
          context,
        ) ||
        chosen.any(
          (item) =>
              !HomeEverydayCandidatesV2.isWeatherEligible(item.item, context),
        )) {
      return null;
    }
    for (final option in HomeEverydayCandidatesV2.generate(
      wardrobe: chosen,
      context: context,
      honorSelectedUpperLayers: true,
    )) {
      final rendered = option.outfit.items.map((item) => item.itemId).toSet();
      if (rendered.length == ids.length &&
          rendered.containsAll(ids) &&
          (!context.weatherProtectionRequired ||
              option.outfit.completeness.weatherComplete)) {
        return option;
      }
    }
    return null;
  }

  static String? _visibleRotationRole(WardrobeItemV2 i) {
    if (i.bodySlots.contains('full_body')) return null;
    if (i.bodySlots.contains('upper_body') && i.layerPosition == 'mid') {
      return 'mid';
    }
    if (i.bodySlots.contains('lower_body') &&
        i.layerPosition != 'skin_base' &&
        !HomeEverydayCandidatesV2.isSportBottom(i)) {
      return 'bottom';
    }
    return null;
  }

  /// Hard-exclude a repeated mid layer or bottom only when a complete fit
  /// with the replacement actually passes. Never force a different jacket or
  /// shoes, downgrade to shorts/sweats, or remove a needed layer for variety.
  static ({Set<String> repeated, V2FlexibleCandidate candidate})?
  planVisibleRotation({
    required List<String> proposed,
    required Set<String> priorDayIds,
    required List<ResolvedWardrobeItemV2> wardrobe,
    required V2CandidateMatrixContext context,
    Set<String> excluded = const {},
    Set<String> rejectedSignatures = const {},
  }) {
    final byId = {for (final entry in wardrobe) entry.itemId: entry};
    final original = proposed.toSet();
    if (original.length != proposed.length ||
        original.any((id) => !byId.containsKey(id)))
      return null;

    final targets = <(String, List<String>)>[];
    final restingTops = <(String, List<String>)>[];
    for (final id in proposed) {
      final item = byId[id]!.item;
      final role = _visibleRotationRole(item);
      final isRestingTee = excluded.contains(id) && isTee(item.canonicalType);
      if (!isRestingTee && (role == null || !priorDayIds.contains(id))) {
        continue;
      }
      final options =
          wardrobe.where((other) {
            final next = other.item;
            if (original.contains(other.itemId) ||
                excluded.contains(other.itemId) ||
                priorDayIds.contains(other.itemId) ||
                !HomeEverydayCandidatesV2.isWeatherEligible(next, context)) {
              return false;
            }
            if (isRestingTee) {
              return next.bodySlots.contains('upper_body') &&
                  (isTee(next.canonicalType) ||
                      next.canonicalFamily == 'top' &&
                          next.layerPosition == 'base');
            }
            return _visibleRotationRole(next) == role &&
                (item.warmth - next.warmth).abs() <= 2 &&
                (item.formality - next.formality).abs() <= 2 &&
                (role != 'bottom' ||
                    OutfitSuitabilityPolicyV2.isShorts(item.canonicalType) ==
                        OutfitSuitabilityPolicyV2.isShorts(next.canonicalType));
          }).toList()..sort((a, b) {
            final warmth = (a.item.warmth - item.warmth).abs().compareTo(
              (b.item.warmth - item.warmth).abs(),
            );
            if (warmth != 0) return warmth;
            final color = item.colorProfile.primary.family;
            final aSame = a.item.colorProfile.primary.family == color ? 1 : 0;
            final bSame = b.item.colorProfile.primary.family == color ? 1 : 0;
            return aSame.compareTo(bSame);
          });
      if (options.isEmpty) continue;
      final entry = (id, options.take(6).map((o) => o.itemId).toList());
      (isRestingTee ? restingTops : targets).add(entry);
    }
    if (targets.isEmpty) return null;
    // A Home outfit normally has no more than one middle and one bottom.
    // Keep the search bounded even if a stale cache contains a malformed plan.
    final visible = targets.take(2).toList();
    for (final swaps in [
      if (visible.length > 1) visible,
      for (final target in visible) [target],
    ]) {
      final changes = [...swaps, ...restingTops.take(1)];
      final resolved = <String, String>{};
      V2FlexibleCandidate? find(int index) {
        if (index >= changes.length) {
          return validateExactSelection(
            proposed: proposed.map((id) => resolved[id] ?? id).toList(),
            wardrobe: wardrobe,
            context: context,
            excluded: excluded,
            rejectedSignatures: rejectedSignatures,
          );
        }
        final (id, alternatives) = changes[index];
        for (final replacement in alternatives) {
          if (resolved.containsValue(replacement)) continue;
          resolved[id] = replacement;
          final candidate = find(index + 1);
          if (candidate != null) return candidate;
        }
        resolved.remove(id);
        return null;
      }

      final candidate = find(0);
      if (candidate != null) {
        return (
          repeated: swaps.map((change) => change.$1).toSet(),
          candidate: candidate,
        );
      }
    }
    return null;
  }

  static V2FlexibleCandidate? choose({
    required List<ResolvedWardrobeItemV2> wardrobe,
    required V2CandidateMatrixContext context,
    Set<String> excludedTees = const {},
    Map<String, int> recentTeeWeights = const {},
    Set<String> adjacentShoes = const {},
    Set<String> adjacentSignatures = const {},
    Map<String, int> recentLayerWeights = const {},
    bool Function(V2FlexibleCandidate)? accepts,
  }) => candidates(
    wardrobe: wardrobe,
    context: context,
    excludedTees: excludedTees,
    recentTeeWeights: recentTeeWeights,
    adjacentShoes: adjacentShoes,
    adjacentSignatures: adjacentSignatures,
    recentLayerWeights: recentLayerWeights,
    accepts: accepts,
  ).firstOrNull;

  static List<V2FlexibleCandidate> candidates({
    required List<ResolvedWardrobeItemV2> wardrobe,
    required V2CandidateMatrixContext context,
    Set<String> excludedTees = const {},
    Map<String, int> recentTeeWeights = const {},
    Set<String> adjacentShoes = const {},
    Set<String> adjacentSignatures = const {},
    Map<String, int> recentLayerWeights = const {},
    Set<String> rotationExcluded = const {},
    Set<String> rejectedSignatures = const {},
    bool allowReuse = false,
    bool Function(V2FlexibleCandidate)? accepts,
  }) {
    final allowed = wardrobe
        .where((value) => !excludedTees.contains(value.itemId))
        .toList(growable: false);
    List<V2FlexibleCandidate> build(List<ResolvedWardrobeItemV2> pool) {
      final choices = HomeEverydayCandidatesV2.generate(
        wardrobe: pool,
        context: context,
        rotationExcluded: rotationExcluded,
        rejectedSignatures: rejectedSignatures,
        allowReuse: allowReuse,
      );
      return accepts == null ? choices : choices.where(accepts).toList();
    }

    final baseline = build(allowed);
    if (baseline.isEmpty) return const [];
    final best = baseline.first;
    Set<String> layers(V2FlexibleCandidate candidate) => candidate.outfit.items
        .map((entry) => rotationLayer(entry.item.layerPosition))
        .whereType<String>()
        .toSet();
    bool sport(V2FlexibleCandidate candidate) => candidate.outfit.items.any(
      (entry) => HomeEverydayCandidatesV2.isSportBottom(entry.item),
    );
    final neededLayers = layers(best);
    bool comparable(V2FlexibleCandidate candidate) =>
        candidate.score >= best.score - 1 &&
        candidate.outfit.completeness.weatherComplete ==
            best.outfit.completeness.weatherComplete &&
        layers(candidate).containsAll(neededLayers) &&
        sport(candidate) == sport(best);
    String key(V2FlexibleCandidate candidate) =>
        signature(candidate.outfit.items.map((entry) => entry.itemId));
    int teeWeight(V2FlexibleCandidate candidate) => candidate.outfit.items
        .where((entry) => isTee(entry.item.canonicalType))
        .fold(0, (sum, entry) => sum + (recentTeeWeights[entry.itemId] ?? 0));
    int layerWeight(V2FlexibleCandidate candidate) => candidate.outfit.items
        .where((entry) => rotationLayer(entry.item.layerPosition) != null)
        .fold(0, (sum, entry) => sum + (recentLayerWeights[entry.itemId] ?? 0));

    final options = {
      for (final option in baseline.where(comparable)) key(option): option,
    };
    void addComparable(List<ResolvedWardrobeItemV2> without) {
      for (final option in build(without).where(comparable)) {
        options.putIfAbsent(key(option), () => option);
      }
    }

    if (recentTeeWeights.isNotEmpty &&
        options.values.every((option) => teeWeight(option) > 0) &&
        allowed.any(
          (entry) =>
              isTee(entry.item.canonicalType) &&
              (recentTeeWeights[entry.itemId] ?? 0) == 0,
        )) {
      addComparable(
        allowed
            .where(
              (entry) =>
                  !isTee(entry.item.canonicalType) ||
                  (recentTeeWeights[entry.itemId] ?? 0) == 0,
            )
            .toList(),
      );
    }

    if (recentLayerWeights.isNotEmpty &&
        options.values.every((option) => layerWeight(option) > 0)) {
      // The matrix can return the same best-scoring layer on every seed.
      // Consider bounded alternate pools without letting a missing layer win.
      final recent = <String, Set<String>>{};
      for (final entry in allowed) {
        final layer = rotationLayer(entry.item.layerPosition);
        if (layer != null &&
            neededLayers.contains(layer) &&
            (recentLayerWeights[entry.itemId] ?? 0) > 0 &&
            allowed.any(
              (other) =>
                  rotationLayer(other.item.layerPosition) == layer &&
                  (recentLayerWeights[other.itemId] ?? 0) <
                      recentLayerWeights[entry.itemId]!,
            )) {
          recent.putIfAbsent(layer, () => <String>{}).add(entry.itemId);
        }
      }
      final exclusions = [
        if (recent.length > 1) recent.values.expand((ids) => ids).toSet(),
        ...recent.values,
      ];
      for (final ids in exclusions) {
        addComparable(
          allowed.where((entry) => !ids.contains(entry.itemId)).toList(),
        );
        if (options.values.any((option) => layerWeight(option) == 0)) break;
      }
    }

    int repeats(V2FlexibleCandidate option) =>
        adjacentSignatures.contains(key(option)) ? 1 : 0;
    int repeatsShoes(V2FlexibleCandidate option) =>
        option.outfit.items.any(
          (entry) =>
              entry.item.bodySlots.contains('feet') &&
              adjacentShoes.contains(entry.itemId),
        )
        ? 1
        : 0;
    final ranked = options.values.toList()
      ..sort((a, b) {
        final outfit = repeats(a).compareTo(repeats(b));
        if (outfit != 0) return outfit;
        final tee = teeWeight(a).compareTo(teeWeight(b));
        if (tee != 0) return tee;
        final layer = layerWeight(a).compareTo(layerWeight(b));
        if (layer != 0) return layer;
        final shoes = repeatsShoes(a).compareTo(repeatsShoes(b));
        if (shoes != 0) return shoes;
        final score = b.score.compareTo(a.score);
        return score != 0 ? score : key(a).compareTo(key(b));
      });
    if (ranked.isEmpty) return [best];

    // Keep only candidates with equivalent variation priority; manual refresh
    // uses this same shortlist for its existing final review. IDs remain unique.
    final first = ranked.first;
    final shortlist = ranked
        .where(
          (option) =>
              repeats(option) == repeats(first) &&
              teeWeight(option) == teeWeight(first) &&
              layerWeight(option) == layerWeight(first) &&
              repeatsShoes(option) == repeatsShoes(first),
        )
        .take(context.maxCandidates);
    return [
      for (final (index, option) in shortlist.indexed)
        V2FlexibleCandidate(
          candidateId: 'v2_${index + 1}',
          outfit: option.outfit,
          score: option.score,
          scoreBreakdown: option.scoreBreakdown,
          functionalAssessment: option.functionalAssessment,
        ),
    ];
  }
}
