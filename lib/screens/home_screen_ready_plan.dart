part of 'home_screen.dart';

class _HomeReadyDay {
  const _HomeReadyDay({
    required this.items,
    required this.weather,
    required this.reason,
    required this.pinned,
    required this.savedAtMs,
    this.notice,
  });
  final List<_HeroOutfitItem> items;
  final _LocalWeather weather;
  final String reason;
  final bool pinned;
  final int savedAtMs;
  final String? notice;
}

extension _HomeReadyPlan on _HomeScreenState {
  List<ResolvedWardrobeItemV2> _starterApproved(
    List<Map<String, dynamic>> wardrobe,
  ) {
    final approvedIds = {
      for (final raw in wardrobe)
        if (approvedOutfitCatalogImageUrl(raw) != null)
          OutfitGenerationService.wardrobeItemId(raw),
    };
    return NativeWardrobeV2Runtime.resolveAll(wardrobe)
        .where((entry) => approvedIds.contains(entry.itemId))
        .toList(growable: false);
  }

  HomeStarterReadiness _starterReadiness(
    DateTime date,
    List<ResolvedWardrobeItemV2> eligible,
  ) => HomeStarterReadiness.fromApproved(
    eligible,
    context: _hasRealReadyForecast(date)
        ? _homeEverydayContext(_weatherForDate(date))
        : const V2CandidateMatrixContext(),
  );

  void _startReadyPlan() {
    _readyPlanUid = _auth.currentUser?.uid;
    final uid = _readyPlanUid;
    if (uid != null) {
      for (final entry in HomeReadyPlanStore.read(uid).entries) {
        try {
          final date = DateTime.parse(entry.key);
          final record = entry.value;
          if (record['noOutfit'] == true) {
            _readyPlanNoOutfit.add(entry.key);
            continue;
          }
          final maps = (record['items'] as List)
              .map((item) => Map<String, dynamic>.from(item as Map))
              .toList();
          final items = _heroItemsFromPersistedMaps(maps, const []);
          if (items.isEmpty || items.any((i) => i.imageUrl == null)) continue;
          _readyDays[entry.key] = _HomeReadyDay(
            items: items,
            weather: _decodeReadyWeather(date, record['weather'] as Map),
            reason: record['reason'] as String,
            pinned: record['pinned'] == true,
            savedAtMs: record['savedAtMs'] as int,
          );
          if (record['synced'] == true) _syncedReadyDays.add(entry.key);
          if (record['liked'] is String)
            _readyLikesByDate[entry.key] = record['liked'] as String;
        } catch (_) {
          // A malformed record must not hide the rest of the cached window.
        }
      }
    }
    _readyPlanTodayKey = _dateKey(DateTime.now());
    _rolloverClock = Timer.periodic(const Duration(seconds: 1), (_) {
      if (_readyPlanTodayKey != _dateKey(DateTime.now())) _rollReadyPlan();
    });
    _forecastRefreshClock = Timer.periodic(
      _HomeScreenState._weatherFreshDuration,
      (_) {
        if (WidgetsBinding.instance.lifecycleState ==
            AppLifecycleState.resumed) {
          unawaited(_loadWeather());
        }
      },
    );
  }

  _LocalWeather _decodeReadyWeather(DateTime date, Map record) => _LocalWeather(
    tempC: record['tempC'] as int,
    isRainy: record['rain'] == true,
    isWindy: record['wind'] == true,
    seasonLabel: record['season'] as String,
    calendarDate: date,
    morningRainSegment: record['morningRain'] == true,
    afternoonRainSegment: record['afternoonRain'] == true,
    eveningRainSegment: record['eveningRain'] == true,
    briefingMorningC: record['morningC'] as int?,
    briefingAfternoonC: record['afternoonC'] as int?,
    briefingEveningC: record['eveningC'] as int?,
    briefingMorningCondition: record['morning'] as String,
    briefingAfternoonCondition: record['afternoon'] as String,
    briefingEveningCondition: record['evening'] as String,
    outfitWhyWeatherNote: record['note'] as String? ?? '',
    rainTimeText: record['rainTime'] as String?,
  );

  Map<String, dynamic> _encodeReadyWeather(_LocalWeather weather) => {
    'tempC': weather.tempC,
    'rain': weather.isRainy,
    'wind': weather.isWindy,
    'season': weather.seasonLabel,
    'morningRain': weather.morningRainSegment,
    'afternoonRain': weather.afternoonRainSegment,
    'eveningRain': weather.eveningRainSegment,
    'morningC': weather.briefingMorningC,
    'afternoonC': weather.briefingAfternoonC,
    'eveningC': weather.briefingEveningC,
    'morning': weather.briefingMorningCondition,
    'afternoon': weather.briefingAfternoonCondition,
    'evening': weather.briefingEveningCondition,
    'note': weather.outfitWhyWeatherNote,
    'rainTime': weather.rainTimeText,
  };

  Future<void> _saveReadyWindow() async {
    final uid = _readyPlanUid;
    if (uid == null || uid != _auth.currentUser?.uid) return;
    try {
      final window = HomeDailyPlanPolicy.window(DateTime.now());
      final keep = [
        ...HomeDailyPlanPolicy.recentDates(window.first),
        ...window,
      ].map(_dateKey).toSet();
      _readyDays.removeWhere((key, _) => !keep.contains(key));
      _checkedReadyServerDays.removeWhere((key) => !keep.contains(key));
      _aiReadyAttempts.removeWhere(
        (key) => !keep.contains(key.split(':').last),
      );
      _recentReadyHistoryChecks.removeWhere((key, _) => !keep.contains(key));
      _readyPlanNoOutfit.removeWhere((key) => !keep.contains(key));
      _readyLikesByDate.removeWhere((key, _) => !keep.contains(key));
      await HomeReadyPlanStore.write(uid, {
        for (final key in _readyPlanNoOutfit)
          if (!_readyDays.containsKey(key)) key: {'noOutfit': true},
        for (final entry in _readyDays.entries)
          entry.key: {
            'items': entry.value.items.map(_heroItemToCacheMap).toList(),
            'weather': _encodeReadyWeather(entry.value.weather),
            'reason': entry.value.reason,
            'pinned': entry.value.pinned,
            'synced': _syncedReadyDays.contains(entry.key),
            if (_readyLikesByDate.containsKey(entry.key))
              'liked': _readyLikesByDate[entry.key],
            'savedAtMs': entry.value.savedAtMs,
          },
      });
    } catch (error) {
      debugPrint('[HOME_READY] disk write failed: $error');
    }
  }

  void _rollReadyPlan() {
    final key = _dateKey(DateTime.now());
    if (!mounted || key == _readyPlanTodayKey) return;
    // The cards change position; the outfits and weather do not change dates.
    _readyPlanTodayKey = key;
    _readyPlanRefreshRequested = true;
    _editedOutfitByDay.clear();
    _editedManuallyByDay.clear();
    _likedOutfitKeyByDay.clear();
    _lastSourceSignatureByDay.clear();
    _lastSyncedEditableOutfitKey = null;
    _rejectedOutfitCombinationKeysByDay.clear();
    _swapRejectedReplacementItemIdsByDay.clear();
    _swapOriginalItemIdByTypeByDay.clear();
    _swapLastSuggestedItemIdByTypeByDay.clear();
    _isOutfitEditMode = false;
    _focusedEditType = null;
    _dayIndex = 0;
    _invalidateHomeHeroBuildCache();
    _redrawReadyPlan();
    _scheduleReadyPlan();
    unawaited(_loadWeather(force: true));
  }

  Set<String> _adjacentReadyIds(
    DateTime date, {
    required bool Function(_HeroOutfitItem) matches,
  }) => {
    for (final offset in [-1, 1])
      for (final item
          in _readyDays[_dateKey(HomeDailyPlanPolicy.day(date, offset))]
                  ?.items ??
              const <_HeroOutfitItem>[])
        if (matches(item) && item.wardrobeItemId != null) item.wardrobeItemId!,
  };

  List<_HeroOutfitItem> _readyItems(DateTime date) =>
      _readyDays[_dateKey(date)]?.items ?? const [];

  Set<String> _restingTeeIds(
    DateTime date,
    List<ResolvedWardrobeItemV2> wardrobe, {
    bool adjacentOnly = false,
  }) {
    final tees = wardrobe
        .where((r) => HomeDailyPlanPolicy.isTee(r.item.canonicalType))
        .map((r) => r.itemId)
        .toSet();
    final restDates = adjacentOnly
        ? [HomeDailyPlanPolicy.day(date, -1), HomeDailyPlanPolicy.day(date, 1)]
        : HomeDailyPlanPolicy.teeRestDates(date);
    return {
      for (final rest in restDates)
        for (final item in _readyItems(rest))
          if (tees.contains(item.wardrobeItemId)) item.wardrobeItemId!,
    };
  }

  Map<String, int> _recentReadyWeights(
    DateTime date, {
    required int days,
    required bool Function(_HeroOutfitItem) matches,
  }) {
    final weights = <String, int>{};
    for (var offset = 1; offset <= days; offset++) {
      for (final item in _readyItems(HomeDailyPlanPolicy.day(date, -offset))) {
        final id = item.wardrobeItemId;
        if (id == null || !matches(item)) continue;
        weights.update(
          id,
          (now) => now + days + 1 - offset,
          ifAbsent: () => days + 1 - offset,
        );
      }
    }
    return weights;
  }

  Map<String, int> _recentReadyTeeWeights(DateTime date) => _recentReadyWeights(
    date,
    days: HomeDailyPlanPolicy.teeHistoryDays,
    matches: (item) => item.type == _HeroWearType.top,
  );

  Map<String, int> _recentReadyLayerWeights(DateTime date) =>
      _recentReadyWeights(
        date,
        days: HomeDailyPlanPolicy.layerHistoryDays,
        matches: (item) =>
            item.type == _HeroWearType.outerwear ||
            item.type == _HeroWearType.midLayer,
      );

  Set<String> _adjacentReadySignatures(DateTime date) => {
    for (final offset in [-1, 1])
      if (_readyDays[_dateKey(HomeDailyPlanPolicy.day(date, offset))]
          case final day?)
        HomeDailyPlanPolicy.signature(_heroOutfitItemIds(day.items)),
  };

  void _scheduleReadyPlan() {
    _readyPlanRefreshRequested = true;
    if (!mounted ||
        _previewEmptyHome ||
        _readyPlanRunning ||
        _lastWardrobeForCache.isEmpty ||
        !_weatherLoaded)
      return;
    _readyPlanRunning = true;
    unawaited(
      Future<void>(() async {
        try {
          while (mounted && _readyPlanRefreshRequested) {
            _readyPlanRefreshRequested = false;
            await _prepareReadyPlan();
          }
        } catch (error) {
          debugPrint('[HOME_READY] preparation failed: $error');
        } finally {
          _readyPlanRunning = false;
        }
      }),
    );
  }

  Future<void> _prepareReadyPlan() async {
    final uid = _auth.currentUser?.uid;
    if (_previewEmptyHome || uid == null || uid != _readyPlanUid) return;
    final dates = HomeDailyPlanPolicy.window(DateTime.now());
    final start = _dateKey(dates.first);
    final wardrobe = _lastWardrobeForCache;
    final byId = {
      for (final raw in wardrobe)
        OutfitGenerationService.wardrobeItemId(raw): raw,
    };
    final resolved = NativeWardrobeV2Runtime.resolveAll(wardrobe);
    final eligible = resolved
        .where((r) => approvedOutfitCatalogImageUrl(byId[r.itemId]!) != null)
        .toList(growable: false);
    bool active() =>
        mounted &&
        !_previewEmptyHome &&
        uid == _auth.currentUser?.uid &&
        start == _dateKey(DateTime.now()) &&
        identical(wardrobe, _lastWardrobeForCache);

    // Adopt existing server outfits before selecting adjacent days. Reserve is
    // local until it enters the two visible days. Read in parallel, select in order.
    final docs = await Future.wait(
      [...HomeDailyPlanPolicy.recentDates(dates.first), ...dates.take(2)].map((
        date,
      ) async {
        final key = _dateKey(date);
        final history = date.isBefore(dates.first);
        final checked = _recentReadyHistoryChecks[key];
        if (_readyDays.containsKey(key) ||
            _checkedReadyServerDays.contains(key) ||
            (history &&
                checked != null &&
                DateTime.now().difference(checked) <
                    const Duration(minutes: 5))) {
          return (date, null as HomeDailyOutfitCacheDocument?, false);
        }
        final doc = await _dailyOutfitCacheService
            .load(uid, key)
            .timeout(const Duration(seconds: 4), onTimeout: () => null);
        return (date, doc, history);
      }),
    );
    if (!active()) return;

    Future<List<_HeroOutfitItem>?> readyImages(
      List<_HeroOutfitItem> items,
    ) async {
      final images = <_HeroOutfitItem>[];
      for (final item in items) {
        final raw = byId[item.wardrobeItemId];
        final url = raw == null ? null : approvedOutfitCatalogImageUrl(raw);
        if (url == null) return null;
        images.add(_heroItemWithDisplayImageUrl(item, url));
      }
      if (images.isEmpty) return null;
      try {
        final decoded = await Future.wait(
          images.map((i) => HomeReadyPlanStore.warmImage(i.imageUrl!)),
        );
        if (decoded.any((value) => !value)) return null;
      } catch (_) {
        return null;
      }
      return images;
    }

    // Recent daily plans supply rotation context on a fresh install too.
    for (final (date, doc, checkedHistory) in docs) {
      final key = _dateKey(date);
      if (checkedHistory) _recentReadyHistoryChecks[key] = DateTime.now();
      if (doc == null) continue;
      _checkedReadyServerDays.add(key);
      final weather =
          _forecastForReadyDate(date) ?? _LocalWeather.fallbackFor(date);
      final items = _heroItemsFromPersistedMaps(doc.items, wardrobe);
      if (items.isEmpty) continue;
      final isPast = date.isBefore(dates.first);
      final pinned = HomeTasteCachePolicy.isUserPinned(
        userModified: doc.userModified,
        persistSource: doc.source,
      );
      if (date != dates.first && !isPast && !pinned) continue;
      final latest = _readyDays[key];
      if (latest != null) continue;
      final approved = isPast
          ? _outfitItemsForCatalogDisplay(items, wardrobe)
          : await readyImages(items);
      if (!active() || _readyDays.containsKey(key)) continue;
      if (approved == null) continue;
      final context = _homeEverydayContext(weather);
      if (!pinned &&
          !isPast &&
          !_readyWardrobeFits(approved, resolved, context, reason: null))
        continue;
      _readyDays[key] = _HomeReadyDay(
        items: approved,
        weather: weather,
        reason:
            HomeUserFacingReason.forDisplay(doc.reasonText) ??
            _homeLocalReason(approved, weather),
        pinned: pinned,
        savedAtMs: doc.clientUpdatedAtMs ?? 0,
      );
      _syncedReadyDays.add(key);
      if (doc.likedOutfitKey case final liked?) _readyLikesByDate[key] = liked;
    }
    if (!active()) return;
    _redrawReadyPlan();

    final aiPicks = await _composeMissingHomeDays(dates, eligible);
    if (!active()) return;

    for (final date in dates) {
      if (!active()) return;
      final key = _dateKey(date);
      final latest = _forecastForReadyDate(date);
      final old = _readyDays[key];
      if (latest == null || !_starterReadiness(date, eligible).complete)
        continue;
      final context = _homeEverydayContext(latest);
      final restingTees = _restingTeeIds(date, resolved);
      final conflict =
          old != null &&
          date != dates.first &&
          _heroOutfitItemIds(old.items).any(restingTees.contains);
      final missing =
          old != null &&
          old.items.any((i) => !byId.containsKey(i.wardrobeItemId));
      if (old?.pinned == true && !missing) continue;
      final change = old == null ? null : _readyForecastChange(old, latest);
      final weatherRejectsOld =
          old != null &&
          _hasRealReadyForecast(date) &&
          !_readyWeatherFits(old.items, resolved, context);
      final unsuitable =
          old != null &&
          (weatherRejectsOld ||
              (change != null &&
                  !_readyWardrobeFits(
                    old.items,
                    resolved,
                    context,
                    reason: change,
                  )));
      final adjacent = _adjacentReadySignatures(date);
      final baseExcluded = _composerForbidden(date, eligible, context);
      final oldRotation = old == null
          ? null
          : _homeVisibleRotation(
              date,
              eligible,
              context,
              excluded: baseExcluded,
              rejected: adjacent,
            );
      if (old != null &&
          !conflict &&
          !missing &&
          !unsuitable &&
          oldRotation == null) {
        // Refresh approved photo URLs, never swap the wardrobe item at midnight.
        if (old.items.any(
          (i) =>
              approvedOutfitCatalogImageUrl(byId[i.wardrobeItemId]!) !=
              i.imageUrl,
        )) {
          final images = await readyImages(old.items);
          if (!active() || !identical(old, _readyDays[key])) return;
          if (images != null) {
            _readyDays[key] = _HomeReadyDay(
              items: images,
              weather: old.weather,
              reason: old.reason,
              pinned: old.pinned,
              savedAtMs: old.savedAtMs,
              notice: old.notice,
            );
            _redrawReadyPlan();
          }
        }
        continue;
      }
      bool accepts(V2FlexibleCandidate option) {
        if (!unsuitable) return true;
        final next = _heroRecommendationFromFlexible(
          flexible: option.outfit,
          weather: latest,
        );
        return next != null &&
            _heroOutfitSignatureFromItems(old.items) !=
                _heroOutfitSignatureFromItems(next.items) &&
            _readyWardrobeFits(next.items, resolved, context, reason: change);
      }

      final proposed = aiPicks[key];
      final proposedRotation = proposed == null
          ? null
          : _homeVisibleRotation(
              date,
              eligible,
              context,
              proposed: proposed.itemIds,
              excluded: baseExcluded,
              rejected: adjacent,
            );
      final rotation = proposedRotation ?? oldRotation;
      final repeated = rotation?.repeated ?? const <String>{};
      final regenerated = proposed == null
          ? null
          : HomeDailyPlanPolicy.validateExactSelection(
              proposed: proposed.itemIds,
              wardrobe: eligible,
              context: context,
              excluded: {...restingTees, ...repeated},
              rejectedSignatures: adjacent,
            );
      final repair = proposedRotation == null || regenerated != null
          ? null
          : await _retryHomeVisibleRotation(date, eligible, context, repeated);
      if (!active() || !identical(old, _readyDays[key])) return;
      final replacement = rotation?.candidate;
      final fresh = [
        regenerated,
        repair,
        replacement,
      ].whereType<V2FlexibleCandidate>().where(accepts).firstOrNull;
      final candidate =
          fresh ??
          HomeDailyPlanPolicy.choose(
            wardrobe: eligible,
            context: context,
            excludedTees: restingTees,
            recentTeeWeights: _recentReadyTeeWeights(date),
            recentLayerWeights: _recentReadyLayerWeights(date),
            adjacentShoes: _adjacentReadyIds(
              date,
              matches: (i) => i.type == _HeroWearType.shoes,
            ),
            adjacentSignatures: _adjacentReadySignatures(date),
            accepts: accepts,
          );
      if (candidate == null) {
        if (old == null || missing || conflict || weatherRejectsOld) {
          _readyDays.remove(key);
          _readyPlanNoOutfit.add(key);
          _redrawReadyPlan();
        } else if (unsuitable) {
          const notice =
              'Počasie sa zmenilo. V šatníku som nenašiel vhodnejší outfit.';
          if (old.notice != notice) {
            _readyDays[key] = _HomeReadyDay(
              items: old.items,
              weather: old.weather,
              reason: old.reason,
              pinned: old.pinned,
              savedAtMs: old.savedAtMs,
              notice: notice,
            );
            _redrawReadyPlan();
          }
        }
        continue;
      }
      final rec = _heroRecommendationFromFlexible(
        flexible: candidate.outfit,
        weather: latest,
      );
      if (rec == null) continue;
      final images = await readyImages(rec.items);
      if (!active() || !identical(old, _readyDays[key])) return;
      if (images == null) {
        if (conflict || missing) {
          _readyDays.remove(key);
          _readyPlanNoOutfit.add(key);
          _redrawReadyPlan();
        }
        continue;
      }
      _readyPlanNoOutfit.remove(key);
      _readyDays[key] = _HomeReadyDay(
        items: _orderedHeroOutfitItems(images),
        weather: latest,
        reason: rec.reason,
        pinned: false,
        savedAtMs: DateTime.now().millisecondsSinceEpoch,
        notice: unsuitable
            ? (change == null
                  ? 'Tento outfit som upravil podľa aktuálneho počasia.'
                  : _readyForecastNotice(change))
            : null,
      );
      _syncedReadyDays.remove(key);
      _redrawReadyPlan();
      await _saveReadyWindow();
    }
    if (!active()) return;
    for (final date in dates.take(2)) {
      final key = _dateKey(date);
      final current = _readyDays[key];
      if (current == null || current.pinned || _syncedReadyDays.contains(key))
        continue;
      unawaited(_syncPreparedVisibleDay(uid, key, current, wardrobe));
    }
    await _saveReadyWindow();
  }

  Future<void> _syncPreparedVisibleDay(
    String uid,
    String key,
    _HomeReadyDay day,
    List<Map<String, dynamic>> wardrobe,
  ) async {
    if (!_syncingReadyDays.add(key)) return;
    try {
      final itemIds = _heroOutfitItemIds(day.items);
      final saved = await _dailyOutfitCacheService.savePreparedDay(
        uid: uid,
        document: HomeDailyOutfitCacheDocument(
          dateKey: key,
          itemIds: itemIds,
          items: day.items.map(_heroItemToCacheMap).toList(growable: false),
          reasonText: day.reason,
          reasonItemIds: itemIds,
          weatherSignature: _homeWeatherSignature(day.weather),
          wardrobeSignature: _wardrobeSignature(wardrobe),
          stylePreferenceFingerprint: _stylePreferenceFingerprint,
          source: 'home_ready_plan',
          userModified: false,
          updatedAt: DateTime.fromMillisecondsSinceEpoch(day.savedAtMs),
          clientUpdatedAtMs: day.savedAtMs,
          cacheSchemaVersion: _homeDailyOutfitCacheSchemaVersion,
        ),
      );
      if (saved &&
          mounted &&
          _auth.currentUser?.uid == uid &&
          identical(day, _readyDays[key])) {
        _syncedReadyDays.add(key);
        await _saveReadyWindow();
      }
    } finally {
      _syncingReadyDays.remove(key);
    }
  }

  HomeForecastChange? _readyForecastChange(
    _HomeReadyDay old,
    _LocalWeather latest,
  ) {
    final date = latest.calendarDate;
    if (!_hasRealReadyForecast(date)) return null;
    final evidence = _homeEvidence(date);
    return HomeDailyPlanPolicy.forecastChange(
      beforeC: old.weather.briefingAfternoonC ?? old.weather.tempC,
      latestC: latest.briefingAfternoonC ?? latest.tempC,
      beforeRain: old.weather.isRainy,
      latestRain: evidence?.wet ?? latest.isRainy,
      beforeWind: old.weather.isWindy,
      latestWind: evidence?.windy ?? latest.isWindy,
    );
  }

  _LocalWeather? _forecastForReadyDate(DateTime date) {
    final key = _dateKey(date);
    final snap = _readyForecasts[key];
    if (snap == null) return null;
    final base = _LocalWeather.fromSnapshot(snap);
    final facts = _homeEvidence(date);
    if (facts == null || !facts.fromForecast) return base;
    return _decodeReadyWeather(date, {
      ..._encodeReadyWeather(base),
      'rain': facts.wet,
      'wind': facts.windy,
    });
  }

  bool _hasRealReadyForecast(DateTime date) =>
      _readyForecasts[_dateKey(date)]?.fromOpenMeteo == true;

  bool _readyWeatherFits(
    List<_HeroOutfitItem> items,
    List<ResolvedWardrobeItemV2> wardrobe,
    V2CandidateMatrixContext context,
  ) {
    final ids = _heroOutfitItemIds(items).toSet();
    final selected = wardrobe
        .where((entry) => ids.contains(entry.itemId))
        .map((entry) => entry.item)
        .toList(growable: false);
    return selected.length == ids.length &&
        selected.every(
          (item) => HomeEverydayCandidatesV2.isWeatherEligible(item, context),
        ) &&
        HomeEverydayCandidatesV2.acceptsLayers(selected, context);
  }

  bool _readyWardrobeFits(
    List<_HeroOutfitItem> items,
    List<ResolvedWardrobeItemV2> wardrobe,
    V2CandidateMatrixContext context, {
    required HomeForecastChange? reason,
  }) {
    final ids = _heroOutfitItemIds(items).toSet();
    final selected = wardrobe
        .where((value) => ids.contains(value.itemId))
        .toList();
    if (!_readyWeatherFits(items, wardrobe, context)) return false;
    if (items.any((i) => i.type == _HeroWearType.bottom) &&
        selected.any((r) => HomeEverydayCandidatesV2.isSportBottom(r.item)) &&
        selected.any((r) => HomeEverydayCandidatesV2.isBoot(r.item))) {
      return false;
    }
    if (reason == HomeForecastChange.colder && (context.tempC ?? 99) <= 8) {
      return items.any(
        (i) =>
            i.type == _HeroWearType.outerwear ||
            i.type == _HeroWearType.midLayer,
      );
    }
    if (reason == HomeForecastChange.warmer && (context.tempC ?? 0) >= 22) {
      return !selected.any(
        (r) =>
            (r.item.layerPosition == 'outer' ||
                r.item.layerPosition == 'shell') &&
            r.item.warmth >= 7,
      );
    }
    return true;
  }

  String _readyForecastNotice(HomeForecastChange change) => switch (change) {
    HomeForecastChange.rain =>
      'Počasie sa zmenilo. Pribudol dážď, upravil som outfit.',
    HomeForecastChange.wind =>
      'Počasie sa zmenilo. Zosilnel vietor, upravil som outfit.',
    HomeForecastChange.colder =>
      'Počasie sa zmenilo. Ochladilo sa, upravil som outfit.',
    HomeForecastChange.warmer =>
      'Počasie sa zmenilo. Oteplilo sa, upravil som outfit.',
  };

  _HeroTodayState _readyHero(DateTime date, {bool emptyWardrobe = false}) {
    final key = _dateKey(date);
    final plan = !emptyWardrobe && _readyPlanUid == _auth.currentUser?.uid
        ? _readyDays[key]
        : null;
    if (plan != null) {
      return _HeroTodayState(
        vm: _HeroBannerVM(description: plan.reason),
        outfitItems: plan.items,
        source: 'ready_plan',
      );
    }
    final noOutfit = emptyWardrobe || _readyPlanNoOutfit.contains(key);
    return _HeroTodayState(
      vm: _HeroBannerVM(
        description: noOutfit
            ? 'Na tento deň nemáš v šatníku dosť vhodných kúskov na celý outfit.'
            : 'Pripravujem outfit…',
      ),
      outfitItems: const [],
      source: noOutfit ? 'ready_plan_empty' : 'loading',
    );
  }

  Future<void> _saveManualReadyDay(
    DateTime date,
    List<_HeroOutfitItem> items,
    String reason,
    List<Map<String, dynamic>> wardrobe,
  ) async {
    final uid = _readyPlanUid;
    if (uid == null || uid != _auth.currentUser?.uid) return;
    final key = _dateKey(date);
    final approved = _outfitItemsForCatalogDisplay(items, wardrobe);
    if (approved.isEmpty || approved.any((i) => i.imageUrl == null)) return;
    final old = _readyDays[key];
    try {
      final decoded = await Future.wait(
        approved.map((i) => HomeReadyPlanStore.warmImage(i.imageUrl!)),
      );
      if (decoded.any((value) => !value)) return;
    } catch (_) {
      return;
    }
    if (!mounted ||
        uid != _auth.currentUser?.uid ||
        !identical(old, _readyDays[key]))
      return;
    _readyDays[key] = _HomeReadyDay(
      items: approved,
      weather: _weatherForDate(date),
      reason: reason,
      pinned: true,
      savedAtMs: DateTime.now().millisecondsSinceEpoch,
    );
    _syncedReadyDays.add(key);
    _redrawReadyPlan();
    await _saveReadyWindow();
    _scheduleReadyPlan();
  }
}
