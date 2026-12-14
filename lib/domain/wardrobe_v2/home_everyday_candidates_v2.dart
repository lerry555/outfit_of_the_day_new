import 'flexible_candidate_matrix_v2.dart';
import 'native_outfit_engine_v2.dart';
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
    bool honorSelectedUpperLayers = false,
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
        V2FlexibleCandidateMatrix.generate(
              wardrobe: pool,
              context: context,
              honorSelectedUpperLayers: honorSelectedUpperLayers,
            )
            .where(
              (candidate) =>
                  candidate.outfit.completeness.coreComplete &&
                  acceptsLayers(
                    candidate.outfit.items.map((entry) => entry.item),
                    context,
                  ),
            )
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
    if (context.homeWeatherFirst &&
        temp != null &&
        !context.homeSnow &&
        temp >= 8 &&
        ((_isOuterLayer(item) &&
                (_winterOuter.hasMatch(type) || item.warmth >= 8)) ||
            (item.bodySlots.contains('feet') &&
                _winterFootwear.hasMatch(type) &&
                item.warmth >= 7)))
      return false;
    if (context.homeWeatherFirst &&
        temp != null &&
        temp <= 7 &&
        _isOuterLayer(item) &&
        type == 'track_jacket' &&
        (temp <= 3 || context.isRainy || context.isWindy) &&
        !canProtectFromWeather(item, context))
      return false;
    if (!context.homeWeatherFirst &&
        _needsProtection(context) &&
        _isOuterLayer(item) &&
        !canProtectFromWeather(item, context)) {
      return false;
    }
    // Guard the pool itself, so no alternate or native fallback can
    // reintroduce a piece that does not suit the weather.
    if (temp != null &&
        temp <= 8 &&
        item.bodySlots.contains('lower_body') &&
        OutfitSuitabilityPolicyV2.isShorts(type)) {
      return false;
    }
    final footwearTemp = context.homeLowestFeelsLikeC ?? temp;
    if (item.bodySlots.contains('feet') && footwearTemp != null) {
      final coldExposed =
          footwearTemp <= 3 ||
          (context.isRainy && footwearTemp <= 8) ||
          (context.isWindy && footwearTemp <= 7);
      if (coldExposed && isLightVentilatedFootwear(item)) return false;
    }
    return !OutfitSuitabilityPolicyV2.isPhysicallyUnsuitable(
      item,
      tempC: temp,
      seasonKey: context.seasonKey,
      isRainy: context.isRainy,
    );
  }

  static final _winterOuter = RegExp(
    r'^(winter_jacket|winter_coat|parka|ski_jacket|down_jacket|down_coat)$',
  );
  static final _winterFootwear = RegExp(r'winter|snow_boot');

  static bool _isOuterLayer(WardrobeItemV2 item) =>
      item.bodySlots.contains('upper_body') &&
      const {'outer', 'shell'}.contains(item.layerPosition);

  static bool _needsProtection(V2CandidateMatrixContext context) =>
      context.weatherProtectionRequired || context.isRainy || context.isWindy;

  /// A layer that keeps you warm and one that shields you from rain need not
  /// be the same garment. Evaluate the outer layer for the forecast, without
  /// letting a generic tag upgrade sports knit or an ordinary hoodie.
  static bool canProtectFromWeather(
    WardrobeItemV2 item,
    V2CandidateMatrixContext context,
  ) {
    if (!_isOuterLayer(item)) return false;
    final type = item.canonicalType.toLowerCase();
    bool hasEvidence(
      Set<String> keys,
      Set<String> values, {
      bool allowBoolean = true,
    }) => item.attributes.entries.any(
      (entry) =>
          keys.contains(entry.key.toLowerCase().replaceAll('_', '')) &&
          ((allowBoolean && entry.value == true) ||
              values.contains(
                entry.value.toString().trim().toLowerCase().replaceAll(
                  RegExp(r'[ -]'),
                  '_',
                ),
              )),
    );
    final rainEvidence =
        hasEvidence(
          const {'waterproof', 'waterresistance'},
          const {'waterproof', 'water_resistant'},
        ) ||
        hasEvidence(
          const {'weatherresistance'},
          const {'waterproof', 'water_resistant'},
          allowBoolean: false,
        );
    final windEvidence =
        hasEvidence(
          const {'windproof'},
          const {'windproof', 'wind_resistant'},
        ) ||
        hasEvidence(
          const {'weatherresistance'},
          const {'windproof', 'wind_resistant'},
          allowBoolean: false,
        );
    final rainShell = const {
      'rain_jacket',
      'rain_shell',
      'raincoat',
      'hardshell',
    }.contains(type);
    final windShell =
        rainShell || const {'windbreaker', 'softshell'}.contains(type);
    final ordinaryLayers = const {
      'blazer',
      'cardigan',
      'fleece',
      'hoodie',
      'suit_jacket',
      'sweater',
      'sweatshirt',
      'track_jacket',
      'zip_hoodie',
    };
    final material = [
      item.attributes['material'],
      item.attributes['material_feel'],
      item.attributes['materialAppearance'],
    ].whereType<String>().join(' ').toLowerCase();
    final exposedFabric = RegExp(
      r'knit|úplet|fleece|jersey|mesh',
    ).hasMatch(material);
    final genericProtection =
        item.outfitFunctions.contains('weather_protection') &&
        !ordinaryLayers.contains(type) &&
        !exposedFabric &&
        // A wind shell alone is not evidence that it can shed rain.
        !const {'windbreaker', 'softshell'}.contains(type);
    if (context.homeWeatherFirst) {
      final winter = _winterOuter.hasMatch(type) && item.warmth >= 7;
      final rain = rainEvidence || rainShell;
      final wind = rain || windEvidence || windShell || winter;
      return (!context.isRainy || rain || (context.homeSnow && winter)) &&
          (!context.isWindy || wind);
    }
    final rain = rainEvidence || rainShell || genericProtection;
    final wind = windEvidence || windShell || genericProtection;
    if (context.isRainy && !rain) return false;
    if (context.isWindy && !wind) return false;
    return rain || wind;
  }

  static bool meetsWeatherProtection(
    Iterable<WardrobeItemV2> items,
    V2CandidateMatrixContext context,
  ) =>
      !_needsProtection(context) ||
      items.any((item) => canProtectFromWeather(item, context));

  static bool acceptsLayers(
    Iterable<WardrobeItemV2> items,
    V2CandidateMatrixContext context,
  ) {
    final upper = items
        .where(
          (item) =>
              item.bodySlots.contains('upper_body') &&
              !item.bodySlots.contains('full_body'),
        )
        .toList();
    if (upper.where((item) => isHomeSweatLayerType(item.canonicalType)).length >
        1) {
      return false;
    }
    if (!context.homeWeatherFirst)
      return meetsWeatherProtection(items, context);
    final typical = OutfitSuitabilityPolicyV2.effectiveTempC(
      tempC: context.tempC,
      feelsLikeC: context.feelsLikeC,
    );
    if (typical == null ||
        typical > 7 ||
        !(typical <= 3 ||
            context.isRainy ||
            context.isWindy ||
            context.homeSnow))
      return true;
    final functionalOuter = upper.where(_isOuterLayer).any((item) {
      final type = item.canonicalType.toLowerCase();
      return ((!isHomeSweatLayerType(type) && type != 'track_jacket' ||
                  context.isRainy ||
                  context.isWindy) &&
              canProtectFromWeather(item, context)) ||
          (_winterOuter.hasMatch(type) &&
              item.warmth >= 7 &&
              (context.homeSnow || typical <= 3));
    });
    final warmth = upper
        .where(
          (item) => const {
            'skin_base',
            'mid',
            'outer',
            'shell',
          }.contains(item.layerPosition),
        )
        .fold(0, (sum, item) => sum + item.warmth);
    return functionalOuter && warmth >= (typical <= 3 ? 8 : 6);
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
