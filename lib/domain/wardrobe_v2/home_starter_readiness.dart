import 'flexible_candidate_matrix_v2.dart';
import 'functional_suitability_v1.dart';
import 'home_everyday_candidates_v2.dart';
import 'outfit_suitability_policy_v2.dart';
import 'wardrobe_v2_resolver.dart';

enum HomeStarterSlot {
  top('Vrch'),
  bottom('Spodok'),
  onePiece('Šaty alebo overal'),
  shoes('Obuv'),
  outer('Vrchná vrstva');

  const HomeStarterSlot(this.label);
  final String label;
}

class HomeStarterReadiness {
  const HomeStarterReadiness(this.steps, this.readySlots);

  static const emptyPreview = HomeStarterReadiness([
    HomeStarterSlot.top,
    HomeStarterSlot.bottom,
    HomeStarterSlot.shoes,
  ], {});

  final List<HomeStarterSlot> steps;
  final Set<HomeStarterSlot> readySlots;

  bool get complete => steps.every(readySlots.contains);

  HomeStarterSlot? get onlyMissing {
    final missing = steps.where((slot) => !readySlots.contains(slot)).toList();
    return missing.length == 1 ? missing.single : null;
  }

  /// Caller provides only items with approved catalog images.
  factory HomeStarterReadiness.fromApproved(
    Iterable<ResolvedWardrobeItemV2> approved, {
    V2CandidateMatrixContext context = const V2CandidateMatrixContext(),
  }) {
    final eligible = approved
        .where(
          (entry) =>
              FunctionalSuitabilityEvaluatorV1.presentationAllowed(
                entry,
                context.stylingPresentation,
              ) &&
              HomeEverydayCandidatesV2.isWeatherEligible(entry.item, context),
        )
        .map((entry) => entry.item)
        .toList(growable: false);
    final full = eligible.any((item) => item.bodySlots.contains('full_body'));
    bool separates(String slot, Set<String> excluded) => eligible.any(
      (item) =>
          !item.bodySlots.contains('full_body') &&
          item.bodySlots.contains(slot) &&
          !excluded.contains(item.layerPosition),
    );
    final top = separates('upper_body', {'outer', 'shell', 'skin_base'});
    final bottom = separates('lower_body', {'skin_base'});
    final shoes = eligible.any((item) => item.bodySlots.contains('feet'));
    final outer = eligible.any(
      (item) =>
          item.bodySlots.contains('upper_body') &&
          !item.bodySlots.contains('full_body') &&
          const {'outer', 'shell'}.contains(item.layerPosition),
    );
    final apparent = OutfitSuitabilityPolicyV2.effectiveTempC(
      tempC: context.tempC,
      feelsLikeC: context.feelsLikeC,
    );
    final needsOuter =
        context.weatherProtectionRequired ||
        (apparent != null && apparent <= 8);
    final onePiecePath = full && !(top && bottom);

    return HomeStarterReadiness(
      [
        if (onePiecePath)
          HomeStarterSlot.onePiece
        else ...[
          HomeStarterSlot.top,
          HomeStarterSlot.bottom,
        ],
        HomeStarterSlot.shoes,
        if (needsOuter) HomeStarterSlot.outer,
      ],
      {
        if (full) HomeStarterSlot.onePiece,
        if (top) HomeStarterSlot.top,
        if (bottom) HomeStarterSlot.bottom,
        if (shoes) HomeStarterSlot.shoes,
        if (outer) HomeStarterSlot.outer,
      },
    );
  }
}
