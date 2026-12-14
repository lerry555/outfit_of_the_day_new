import 'dart:convert';
import 'dart:math';

import 'package:cloud_functions/cloud_functions.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

import 'hourly_weather_service.dart';

class HomeAiDayInput {
  const HomeAiDayInput({
    required this.date,
    required this.forecast,
    this.forbiddenIds = const {},
    this.recentIds = const {},
    this.avoidExactIds = const {},
  });

  final DateTime date;
  final HomeAiWeatherEvidence forecast;
  final Set<String> forbiddenIds, recentIds, avoidExactIds;

  String get key => date.toIso8601String().substring(0, 10);

  Map<String, dynamic> toMap() => {
    'date': key,
    ...forecast.toMap(),
    'forbidden': forbiddenIds.toList()..sort(),
    'recent': recentIds.toList()..sort(),
    'avoidExact': avoidExactIds.toList()..sort(),
  };
}

class HomeAiWeatherEvidence {
  HomeAiWeatherEvidence(
    OutfitWeatherDaySnapshot snapshot, {
    required DateTime now,
  }) : tempC = snapshot.mainChipTempC,
       hours = _remainingHours(snapshot, now),
       fromForecast = snapshot.fromOpenMeteo,
       _rain = snapshot.willRain,
       _wind = snapshot.isWindy;

  final int tempC;
  final List<OutfitWeatherHour> hours;
  final bool fromForecast;
  final bool _rain, _wind;

  static List<OutfitWeatherHour> _remainingHours(
    OutfitWeatherDaySnapshot snap,
    DateTime now,
  ) {
    final today =
        snap.date.year == now.year &&
        snap.date.month == now.month &&
        snap.date.day == now.day;
    final start = today ? max(6, now.hour) : 6;
    final selected = snap.outfitHours.where(
      (h) => h.hour >= start && h.hour <= 22,
    );
    return List.unmodifiable(selected);
  }

  double get coldestFeelsLike {
    final values = hours
        .map((h) => h.feelsLikeC ?? h.temperatureC)
        .whereType<double>();
    return values.isEmpty ? tempC.toDouble() : values.reduce(min);
  }

  double get typicalFeelsLike {
    final values =
        hours
            .map((h) => h.feelsLikeC ?? h.temperatureC)
            .whereType<double>()
            .toList()
          ..sort();
    if (values.isEmpty) return tempC.toDouble();
    final mid = values.length ~/ 2;
    return values.length.isOdd
        ? values[mid]
        : (values[mid - 1] + values[mid]) / 2;
  }

  bool get snow => hours.any(
    (h) =>
        (h.snowCm ?? 0) > 0 ||
        const {71, 73, 75, 77, 85, 86}.contains(h.weatherCode),
  );

  bool get wet => hours.isEmpty
      ? _rain
      : snow ||
            hours.any(
              (h) =>
                  (h.precipitationMm ?? 0) >= 0.3 ||
                  (h.rainMm ?? 0) >= 0.3 ||
                  (h.snowCm ?? 0) > 0 ||
                  ((h.precipitationPercent ?? 0) >= 65 &&
                      (h.weatherCode ?? 0) >= 51),
            );

  bool get windy => hours.isEmpty
      ? _wind
      : hours.any((h) => (h.windKmh ?? 0) >= 25 || (h.gustKmh ?? 0) >= 40);

  bool get needsClosedFootwear =>
      coldestFeelsLike <= 3 ||
      (wet && coldestFeelsLike <= 8) ||
      (windy && coldestFeelsLike <= 7);

  Map<String, dynamic> toMap() => {
    'tempC': tempC,
    'wet': wet,
    'windy': windy,
    'cold': needsClosedFootwear,
    'hours': hours.map((h) => h.toModelMap()).toList(growable: false),
  };
}

class HomeAiOutfitPick {
  const HomeAiOutfitPick(this.itemIds, this.reason);

  final List<String> itemIds;
  final String reason;
}

class HomeAiComposerService {
  const HomeAiComposerService();

  // Enabled together with the verified callable at rollout, not by an older
  // Android build targeting a Firebase project without this backend.
  static const enabled = bool.fromEnvironment('HOME_AI_COMPOSER');
  static const _visual = bool.fromEnvironment(
    'HOME_AI_CATALOG_VISUALS',
    defaultValue: true,
  );
  static const maxItems = 120;

  Future<Map<String, HomeAiOutfitPick>> compose({
    required List<HomeAiDayInput> dates,
    required Iterable<String> wardrobeIds,
    bool reuseSamePlan = false,
  }) async {
    if (!enabled || dates.isEmpty || dates.length > 3) return const {};
    final ids = wardrobeIds.toSet().take(maxItems).toList(growable: false);
    if (ids.length < 2) return const {};
    final days = dates.map((d) => d.toMap()).toList(growable: false);
    final request = <String, dynamic>{
      'days': days,
      'itemIds': ids,
      'visual': _visual,
    };
    final requestId = reuseSamePlan
        ? 'home_auto_${sha256.convert(utf8.encode(jsonEncode(request)))}'
        : 'home_click_${DateTime.now().microsecondsSinceEpoch}_${Random.secure().nextInt(1 << 30)}';
    try {
      final result = await FirebaseFunctions.instanceFor(region: 'us-east1')
          .httpsCallable(
            'composeHomeOutfitsV1',
            options: HttpsCallableOptions(timeout: const Duration(seconds: 55)),
          )
          .call({...request, 'requestId': requestId});
      final body = result.data;
      if (body is! Map || body['outfits'] is! List) return const {};
      final picks = decode(
        body['outfits'] as List,
        dates.map((d) => d.key).toSet(),
      );
      debugPrint(
        '[HOME_COMPOSER] accepted=${picks.length} model=${body['model']} photos=${body['photos']}',
      );
      return picks;
    } catch (_) {
      debugPrint('[HOME_COMPOSER] local_fallback');
      return const {};
    }
  }

  @visibleForTesting
  static Map<String, HomeAiOutfitPick> decode(List outfits, Set<String> dates) {
    final picks = <String, HomeAiOutfitPick>{};
    for (final row in outfits) {
      if (row is! Map || row['status'] != 'ok') continue;
      final date = row['date'];
      final picked = row['itemIds'];
      if (date is! String ||
          !dates.contains(date) ||
          picks.containsKey(date) ||
          picked is! List ||
          picked.length < 2 ||
          picked.length > 14 ||
          picked.any((id) => id is! String || id.isEmpty) ||
          picked.toSet().length != picked.length)
        continue;
      picks[date] = HomeAiOutfitPick(
        picked.cast<String>().toList(growable: false),
        row['reason'] is String ? (row['reason'] as String).trim() : '',
      );
    }
    return picks;
  }
}
