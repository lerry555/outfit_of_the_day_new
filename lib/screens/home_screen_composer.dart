part of 'home_screen.dart';

extension _HomeAiComposer on _HomeScreenState {
  HomeAiWeatherEvidence? _homeEvidence(DateTime date) {
    final latest = _readyForecasts[_dateKey(date)];
    if (latest == null) return null;
    return HomeAiWeatherEvidence(latest, now: DateTime.now());
  }

  /// Send the whole small wardrobe; for a very large one interleave the roles
  /// so 120 similar shirts never crowd the shoes and outerwear out.
  Iterable<String> _homeComposerIds(List<ResolvedWardrobeItemV2> items) sync* {
    final roles = <String, List<String>>{};
    for (final item in items) {
      final i = item.item;
      final role = [
        i.bodySlots.join(','),
        i.layerPosition,
        if (HomeEverydayCandidatesV2.isLightVentilatedFootwear(i)) 'ventilated',
      ].join('|');
      roles.putIfAbsent(role, () => []).add(item.itemId);
    }
    for (var index = 0; ; index++) {
      var any = false;
      for (final ids in roles.values) {
        if (index >= ids.length) continue;
        any = true;
        yield ids[index];
      }
      if (!any) break;
    }
  }

  Set<String> _composerForbidden(
    DateTime date,
    List<ResolvedWardrobeItemV2> wardrobe,
    V2CandidateMatrixContext context,
  ) => {
    ..._restingTeeIds(date, wardrobe),
    for (final item in wardrobe)
      if (!HomeEverydayCandidatesV2.isWeatherEligible(item.item, context))
        item.itemId,
  };

  String _homeLocalReason(List<_HeroOutfitItem> items, _LocalWeather weather) =>
      HomeUserFacingReason.fromLocalSelection(
        tempC: weather.tempC,
        isRainy: weather.isRainy,
        isWindy: weather.isWindy,
        garmentLabels: items.map((i) => i.label).toList(growable: false),
        outerwearLabel: items
            .where((i) => i.type == _HeroWearType.outerwear)
            .firstOrNull
            ?.label,
      );

  Future<Map<String, HomeAiOutfitPick>> _composeMissingHomeDays(
    List<DateTime> dates,
    List<ResolvedWardrobeItemV2> eligible,
  ) async {
    if (!HomeAiComposerService.enabled || eligible.length < 2) return const {};
    final requests = <HomeAiDayInput>[];
    for (final date in dates) {
      final weather = _forecastForReadyDate(date);
      final facts = _homeEvidence(date);
      if (weather == null ||
          facts?.fromForecast != true ||
          !_starterReadiness(date, eligible).complete)
        continue;
      final context = _homeEverydayContext(weather);
      final key = _dateKey(date);
      final existing = _readyDays[key];
      if (existing?.pinned == true) continue;
      final ids = _heroOutfitItemIds(existing?.items ?? const []).toSet();
      final forbidden = _composerForbidden(date, eligible, context);
      final kept = date == dates.first
          ? forbidden.difference(_restingTeeIds(date, eligible))
          : forbidden;
      final stillAvailable = ids.every(
        (id) => eligible.any((i) => i.itemId == id),
      );
      final weatherChange = existing == null
          ? null
          : _readyForecastChange(existing, weather);
      final needsChange =
          existing == null ||
          ids.isEmpty ||
          !stillAvailable ||
          ids.any(kept.contains) ||
          !_readyWeatherFits(existing.items, eligible, context) ||
          (weatherChange != null &&
              !_readyWardrobeFits(
                existing.items,
                eligible,
                context,
                reason: weatherChange,
              ));
      if (!needsChange || _aiReadyAttempts.contains(key)) continue;
      requests.add(
        HomeAiDayInput(
          date: date,
          forecast: facts!,
          forbiddenIds: forbidden,
          recentIds: {
            ..._recentReadyTeeWeights(date).keys,
            ..._recentReadyLayerWeights(date).keys,
            ..._adjacentReadyIds(
              date,
              matches: (i) => i.type == _HeroWearType.shoes,
            ),
          },
          avoidExactIds: ids,
        ),
      );
    }
    if (requests.isEmpty) return const {};
    // Background resume/forecast refresh must not charge again for the same
    // unprepared date just because a photo is still coming down.
    _aiReadyAttempts.addAll(requests.map((d) => d.key));
    return const HomeAiComposerService().compose(
      dates: requests,
      wardrobeIds: _homeComposerIds(eligible),
      reuseSamePlan: true,
    );
  }

  Future<V2FlexibleCandidate?> _composeHomeManualCandidate({
    required List<ResolvedWardrobeItemV2> eligible,
    required _LocalWeather weather,
    required V2CandidateMatrixContext context,
    required Set<String> previousIds,
    required Set<String> rejectedSignatures,
  }) async {
    final date = weather.calendarDate;
    final facts = _homeEvidence(date);
    if (!HomeAiComposerService.enabled ||
        facts?.fromForecast != true ||
        eligible.length < 2)
      return null;
    final forbidden = _composerForbidden(date, eligible, context);
    final request = HomeAiDayInput(
      date: date,
      forecast: facts!,
      forbiddenIds: forbidden,
      recentIds: {
        ...previousIds,
        ..._recentReadyTeeWeights(date).keys,
        ..._recentReadyLayerWeights(date).keys,
      },
      avoidExactIds: previousIds,
    );
    final response = await const HomeAiComposerService().compose(
      dates: [request],
      wardrobeIds: _homeComposerIds(eligible),
    );
    final pick = response[request.key];
    if (pick == null) return null;
    return HomeDailyPlanPolicy.validateExactSelection(
      proposed: pick.itemIds,
      wardrobe: eligible,
      context: context,
      excluded: forbidden,
      rejectedSignatures: rejectedSignatures,
    );
  }
}
