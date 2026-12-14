import 'outfit_composition_v2.dart';
import 'outfit_suitability_policy_v2.dart';
import 'wardrobe_v2_resolver.dart';

class NativeOutfitRequestV2 {
  const NativeOutfitRequestV2({
    this.weatherProtectionRequired = false,
    this.minimumFormality = 1,
    this.requiredFunctions = const {},
    this.preferOnePiece = false,
    this.tempC,
    this.feelsLikeC,
    this.eveningTempC,
    this.seasonKey = '',
    this.activityType = '',
    this.requestedItemIds = const {},
    this.formalityFloor,
    this.forbiddenCanonicalTypes = const {},
    this.optionalUpperLayerRequested = false,
    this.homeWeatherFirst = false,
    this.honorSelectedUpperLayers = false,
  });
  final bool weatherProtectionRequired,
      preferOnePiece,
      optionalUpperLayerRequested;
  final bool homeWeatherFirst, honorSelectedUpperLayers;
  final int minimumFormality;
  final int? tempC, feelsLikeC, eveningTempC, formalityFloor;
  final String seasonKey;
  final String activityType;
  final Set<String> requiredFunctions,
      requestedItemIds,
      forbiddenCanonicalTypes;

  int get resolvedFormalityFloor => formalityFloor ?? minimumFormality;

  int? get effectiveTempC => OutfitSuitabilityPolicyV2.effectiveTempC(
    tempC: tempC,
    feelsLikeC: feelsLikeC,
  );
}

bool isHomeSweatLayerType(String canonicalType) => const {
  'hoodie',
  'zip_hoodie',
  'sweatshirt',
  'crewneck_sweatshirt',
}.contains(canonicalType.toLowerCase());

/// Provider/UI-independent native V2 composition engine.
abstract final class NativeOutfitEngineV2 {
  static OutfitCompositionV2? compose(
    Iterable<ResolvedWardrobeItemV2> wardrobe,
    NativeOutfitRequestV2 request,
  ) {
    final available = wardrobe
        .where((x) => x.item.formality >= request.minimumFormality)
        .toList(growable: false);
    bool isSelected(List<OutfitCompositionItemV2> selected, String id) =>
        selected.any((chosen) => chosen.itemId == id);

    bool physicallyUnsuitable(ResolvedWardrobeItemV2 value) {
      if (request.forbiddenCanonicalTypes.contains(value.item.canonicalType)) {
        return true;
      }
      return OutfitSuitabilityPolicyV2.isPhysicallyUnsuitable(
        value.item,
        tempC: request.effectiveTempC,
        seasonKey: request.seasonKey,
        isRainy: request.weatherProtectionRequired,
        activityType: request.activityType,
      );
    }

    ResolvedWardrobeItemV2? pick(
      bool Function(ResolvedWardrobeItemV2) test, {
      int Function(ResolvedWardrobeItemV2)? rank,
      bool allowUnsafeFallback = true,
    }) {
      ResolvedWardrobeItemV2? best;
      var bestRank = 1 << 20;
      for (final value in available) {
        if (!test(value)) continue;
        if (physicallyUnsuitable(value)) continue;
        var r = rank?.call(value) ?? 0;
        if (request.requestedItemIds.contains(value.itemId)) r -= 50;
        if (r < bestRank) {
          bestRank = r;
          best = value;
        }
      }
      if (best != null || !allowUnsafeFallback) return best;
      for (final value in available) {
        if (!test(value)) continue;
        if (request.forbiddenCanonicalTypes.contains(
          value.item.canonicalType,
        )) {
          continue;
        }
        return value;
      }
      return null;
    }

    bool isUpperLayer(ResolvedWardrobeItemV2 x) {
      if (x.item.bodySlots.contains('full_body')) return false;
      if (x.item.bodySlots.contains('feet')) return false;
      if (x.item.bodySlots.contains('lower_body') &&
          !x.item.bodySlots.contains('upper_body')) {
        return false;
      }
      return x.item.bodySlots.contains('upper_body');
    }

    bool wantsLayer(String layer, ResolvedWardrobeItemV2 candidate) {
      if (request.requiredFunctions.any(
        candidate.item.outfitFunctions.contains,
      )) {
        return true;
      }
      final temp = request.effectiveTempC;
      if (layer == 'skin_base') {
        return temp != null && temp <= 6;
      }
      // A checked Home selection already contains exactly the layers Luna
      // chose. Do not silently drop a light layer for a mild, windy day.
      if (request.homeWeatherFirst && request.honorSelectedUpperLayers) {
        return true;
      }
      if (layer == 'mid') {
        if (temp == null) return true;
        if (request.eveningTempC != null &&
            request.eveningTempC! <= 12 &&
            temp <= 24 &&
            candidate.item.warmth <= 6) {
          return true;
        }
        return temp <= 16;
      }
      if (layer == 'outer' || layer == 'shell') {
        if (request.weatherProtectionRequired) return true;
        if (temp != null && temp <= 12) return true;
        final formalOuter =
            candidate.item.formality >= 7 && candidate.item.warmth <= 5;
        if (formalOuter &&
            request.resolvedFormalityFloor >= 6 &&
            (temp == null || temp <= 24)) {
          return true;
        }
        if (formalOuter &&
            request.resolvedFormalityFloor >= 5 &&
            temp != null &&
            temp <= 18) {
          return true;
        }
        return false;
      }
      return false;
    }

    int layerWarmthRank(ResolvedWardrobeItemV2 value) {
      final temp = request.effectiveTempC;
      final type = value.item.canonicalType.toLowerCase();
      var rank = 0;
      if (temp != null) {
        final target = temp >= 24
            ? 3
            : temp >= 18
            ? 4
            : temp >= 10
            ? 6
            : 8;
        rank += (value.item.warmth - target).abs();
      }
      if (request.weatherProtectionRequired && !request.homeWeatherFirst) {
        final rainCapable =
            type.contains('rain') ||
            value.item.outfitFunctions.contains('weather_protection');
        if (rainCapable && !type.contains('winter')) rank -= 12;
        if (type.contains('track')) rank += 8;
      }
      if (request.resolvedFormalityFloor >= 5) {
        if (type.contains('suit_jacket') || type.contains('blazer')) {
          rank -= 8;
        }
        if (type.contains('track')) rank += 10;
      }
      return rank;
    }

    final onePiece = pick(
      (x) => x.item.bodySlots.contains('full_body'),
      rank: (x) => request.resolvedFormalityFloor >= 5 ? -x.item.formality : 0,
    );
    final upper = pick(
      (x) =>
          x.item.bodySlots.contains('upper_body') &&
          !const {'mid', 'outer', 'shell'}.contains(x.item.layerPosition),
      rank: (x) => request.resolvedFormalityFloor >= 5 ? -x.item.formality : 0,
    );
    final lower = pick(
      (x) =>
          x.item.bodySlots.contains('lower_body') &&
          x.item.layerPosition != 'skin_base',
      allowUnsafeFallback: false,
      rank: (x) => request.resolvedFormalityFloor >= 5 ? -x.item.formality : 0,
    );
    final footwear = pick(
      (x) => x.item.bodySlots.contains('feet'),
      rank: (x) => OutfitSuitabilityPolicyV2.footwearPreferenceRank(
        x.item,
        activityType: request.activityType,
        formalityFloorValue: request.resolvedFormalityFloor,
        isRainy: request.weatherProtectionRequired,
        tempC: request.effectiveTempC,
        seasonKey: request.seasonKey,
      ),
      // A footwear thermal/season rejection is not eligible for the legacy
      // fallback pass. Returning no composition is safer than silently
      // restoring a physically unsuitable boot.
      allowUnsafeFallback: false,
    );
    final useOnePiece =
        onePiece != null &&
        (request.preferOnePiece || upper == null || lower == null);
    if (footwear == null ||
        (!useOnePiece && (upper == null || lower == null))) {
      return null;
    }
    final selected = <OutfitCompositionItemV2>[];
    void add(
      ResolvedWardrobeItemV2 value,
      CompositionRoleV2 role,
      String group,
      bool required,
      String reason,
    ) => selected.add(
      OutfitCompositionItemV2(
        itemId: value.itemId,
        item: value.item,
        role: role,
        compositionGroup: group,
        required: required,
        selectionReason: reason,
      ),
    );
    if (useOnePiece) {
      add(
        onePiece,
        CompositionRoleV2.core,
        'full_body_core',
        true,
        'one_piece_template',
      );
    } else {
      add(
        upper!,
        CompositionRoleV2.core,
        'upper_body_core',
        true,
        'separates_template',
      );
      add(
        lower!,
        CompositionRoleV2.core,
        'lower_body_core',
        true,
        'separates_template',
      );
    }
    add(
      footwear,
      CompositionRoleV2.core,
      'footwear',
      true,
      'core_foot_support',
    );

    bool duplicatesHomeSweatLayer(ResolvedWardrobeItemV2 entry) =>
        request.homeWeatherFirst &&
        isHomeSweatLayerType(entry.item.canonicalType) &&
        selected.any((piece) => isHomeSweatLayerType(piece.item.canonicalType));

    for (final layer in ['skin_base', 'mid', 'outer', 'shell']) {
      final candidate = pick(
        (x) =>
            x.item.layerPosition == layer &&
            !isSelected(selected, x.itemId) &&
            !duplicatesHomeSweatLayer(x) &&
            (layer == 'skin_base' || isUpperLayer(x)),
        rank: layerWarmthRank,
      );
      if (candidate != null && wantsLayer(layer, candidate)) {
        add(
          candidate,
          CompositionRoleV2.conditional,
          'layer_$layer',
          false,
          'weather_or_function',
        );
      }
    }

    // Explicit backup-layer intent is global and slot-based. If ordinary
    // weather logic did not already add an upper layer, choose one light,
    // physically suitable mid/outer/shell option and no more.
    if (request.optionalUpperLayerRequested &&
        !selected.any(
          (item) =>
              const {
                'mid',
                'outer',
                'shell',
              }.contains(item.item.layerPosition) &&
              item.item.bodySlots.contains('upper_body'),
        )) {
      final backupLayer = pick(
        (x) =>
            const {'mid', 'outer', 'shell'}.contains(x.item.layerPosition) &&
            isUpperLayer(x) &&
            !isSelected(selected, x.itemId) &&
            !duplicatesHomeSweatLayer(x),
        rank: layerWarmthRank,
        allowUnsafeFallback: false,
      );
      if (backupLayer != null) {
        add(
          backupLayer,
          CompositionRoleV2.conditional,
          'layer_user_backup',
          false,
          'user_requested_backup_layer',
        );
      }
    }

    final accessoryGroups = <String>{};
    for (final candidate in available) {
      final group = candidate.item.accessoryGroup;
      if (group == null || group.isEmpty || accessoryGroups.contains(group)) {
        continue;
      }
      if (selected.any((x) => x.itemId == candidate.itemId)) continue;
      add(
        candidate,
        CompositionRoleV2.finishing,
        group,
        false,
        'optional_enhancement',
      );
      accessoryGroups.add(group);
      if (selected.length >= (useOnePiece ? 6 : 7)) {
        break;
      }
    }
    final result = OutfitCompositionV2(
      template: useOnePiece
          ? OutfitTemplateV2.onePiece
          : OutfitTemplateV2.separates,
      items: selected,
    );
    return result.compatibilityErrors().isEmpty ? result : null;
  }
}
