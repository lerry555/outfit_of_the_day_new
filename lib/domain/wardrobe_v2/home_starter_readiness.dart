import 'flexible_candidate_matrix_v2.dart';
import 'functional_suitability_v1.dart';
import 'home_everyday_candidates_v2.dart';
import 'outfit_suitability_policy_v2.dart';
import 'wardrobe_v2_resolver.dart';

enum HomeStarterSlot {
  top('Vrch', 5),
  bottom('Spodok', 2),
  onePiece('Šaty alebo overal', 5),
  shoes('Obuv', 2),
  outer('Vrchná vrstva', 1);

  const HomeStarterSlot(this.label, this.minimum);

  final String label;
  final int minimum;
}

class HomeStarterReadiness {
  const HomeStarterReadiness._(this.steps, this.counts, this.suitableSlots);

  static const emptyPreview = HomeStarterReadiness._(
    [HomeStarterSlot.top, HomeStarterSlot.bottom, HomeStarterSlot.shoes],
    {},
    {},
  );

  final List<HomeStarterSlot> steps;
  final Map<HomeStarterSlot, int> counts;
  final Set<HomeStarterSlot> suitableSlots;

  int count(HomeStarterSlot slot) => counts[slot] ?? 0;
  bool hasMinimum(HomeStarterSlot slot) => count(slot) >= slot.minimum;
  bool isReady(HomeStarterSlot slot) =>
      hasMinimum(slot) && suitableSlots.contains(slot);
  int progress(HomeStarterSlot slot) =>
      hasMinimum(slot) ? slot.minimum : count(slot);

  Set<HomeStarterSlot> get readySlots => steps.where(isReady).toSet();
  bool get complete => steps.every(isReady);
  bool get needsWeatherSuitableItem =>
      steps.any((slot) => hasMinimum(slot) && !suitableSlots.contains(slot));

  HomeStarterSlot? get onlyMissing {
    final missing = steps.where((slot) => !isReady(slot)).toList();
    return missing.length == 1 ? missing.single : null;
  }

  /// Caller provides only items with approved catalog images.
  /// The minimum is about wardrobe variety. Weather can still rule out an
  /// outfit, but it doesn't make off-season garments vanish from the count.
  factory HomeStarterReadiness.fromApproved(
    Iterable<ResolvedWardrobeItemV2> approved, {
    V2CandidateMatrixContext context = const V2CandidateMatrixContext(),
  }) {
    final bySlot = <HomeStarterSlot, Set<String>>{};
    final suitableSlots = <HomeStarterSlot>{};
    for (final entry in approved) {
      if (entry.itemId.isEmpty ||
          !FunctionalSuitabilityEvaluatorV1.presentationAllowed(
            entry,
            context.stylingPresentation,
          )) {
        continue;
      }
      final item = entry.item;
      final fullBody = item.bodySlots.contains('full_body');
      final outer = const {'outer', 'shell'}.contains(item.layerPosition);
      final core = item.layerPosition != 'skin_base';
      final slots = [
        if (fullBody) HomeStarterSlot.onePiece,
        if (!fullBody && core && item.bodySlots.contains('upper_body'))
          (outer ? HomeStarterSlot.outer : HomeStarterSlot.top),
        // The resolver tags ordinary jeans and trousers as outer. That
        // does not make them jackets or exclude them from the bottom total.
        if (!fullBody && core && item.bodySlots.contains('lower_body'))
          HomeStarterSlot.bottom,
        if (item.bodySlots.contains('feet')) HomeStarterSlot.shoes,
      ];
      final suitable = HomeEverydayCandidatesV2.isWeatherEligible(
        item,
        context,
      );
      for (final slot in slots) {
        bySlot.putIfAbsent(slot, () => {}).add(entry.itemId);
        if (suitable) suitableSlots.add(slot);
      }
    }
    final counts = {
      for (final entry in bySlot.entries) entry.key: entry.value.length,
    };

    final apparent = OutfitSuitabilityPolicyV2.effectiveTempC(
      tempC: context.tempC,
      feelsLikeC: context.feelsLikeC,
    );
    final needsOuter =
        context.weatherProtectionRequired ||
        (apparent != null && apparent <= 8);
    const separates = [HomeStarterSlot.top, HomeStarterSlot.bottom];
    const fullBody = [HomeStarterSlot.onePiece];

    int missingFor(List<HomeStarterSlot> path) => path.fold(0, (total, slot) {
      final missing = slot.minimum - (counts[slot] ?? 0);
      if (missing > 0) return total + missing;
      return total + (suitableSlots.contains(slot) ? 0 : 1);
    });

    final prefersOnePiece =
        (counts[HomeStarterSlot.onePiece] ?? 0) > 0 &&
        missingFor(fullBody) < missingFor(separates);

    return HomeStarterReadiness._(
      [
        ...prefersOnePiece ? fullBody : separates,
        HomeStarterSlot.shoes,
        if (needsOuter) HomeStarterSlot.outer,
      ],
      counts,
      suitableSlots,
    );
  }
}
