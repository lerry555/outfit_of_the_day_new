import 'flexible_candidate_matrix_v2.dart';
import 'home_everyday_candidates_v2.dart';
import 'wardrobe_v2_resolver.dart';

enum HomeForecastChange { rain, wind, colder, warmer }

abstract final class HomeDailyPlanPolicy {
  static DateTime day(DateTime date, [int offset = 0]) =>
      DateTime(date.year, date.month, date.day + offset);

  static List<DateTime> window(DateTime date) => [
    for (var index = 0; index < 3; index++) day(date, index),
  ];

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

  static V2FlexibleCandidate? choose({
    required List<ResolvedWardrobeItemV2> wardrobe,
    required V2CandidateMatrixContext context,
    Set<String> adjacentTees = const {},
    Set<String> adjacentShoes = const {},
    Set<String> adjacentSignatures = const {},
    bool Function(V2FlexibleCandidate)? accepts,
  }) {
    // Hygiene is a hard exclusion from every pool; a sparse wardrobe may have
    // no complete suggestion. It never justifies quietly repeating a tee.
    final allowed = wardrobe
        .where((value) => !adjacentTees.contains(value.itemId))
        .toList(growable: false);
    var choices = HomeEverydayCandidatesV2.generate(
      wardrobe: allowed,
      context: context,
    );
    if (accepts != null) {
      choices = choices.where(accepts).toList(growable: false);
    }
    if (choices.isEmpty) return null;
    final best = choices.first;
    final similar = choices
        .where(
          (candidate) =>
              candidate.score >= best.score - 1 &&
              candidate.outfit.completeness.weatherComplete ==
                  best.outfit.completeness.weatherComplete,
        )
        .toList();
    // Shoes first only as a tie-break in an already suitable band.
    bool repeatsShoes(V2FlexibleCandidate candidate) =>
        candidate.outfit.items.any(
          (item) =>
              item.item.bodySlots.contains('feet') &&
              adjacentShoes.contains(item.itemId),
        );
    bool repeatsOutfit(V2FlexibleCandidate candidate) => adjacentSignatures
        .contains(signature(candidate.outfit.items.map((item) => item.itemId)));
    for (final candidate in similar) {
      if (!repeatsOutfit(candidate) && !repeatsShoes(candidate))
        return candidate;
    }
    for (final candidate in similar) {
      if (!repeatsOutfit(candidate)) return candidate;
    }
    return best;
  }
}
