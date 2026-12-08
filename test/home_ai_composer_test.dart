import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/home_ai_composer_service.dart';
import 'package:outfitofTheDay/Services/hourly_weather_service.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/flexible_candidate_matrix_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_daily_plan_policy.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_everyday_candidates_v2.dart';

import 'home_everyday_candidates_v2_test.dart'
    show shirtA, shirtB, jeans, boots, mesh, ids;

OutfitWeatherDaySnapshot snapshot(
  DateTime date,
  List<OutfitWeatherHour> hours,
) => OutfitWeatherDaySnapshot(
  cityName: 'not sent',
  date: date,
  morningTempC: 3,
  noonTempC: 6,
  eveningTempC: 5,
  minTempC: 1,
  maxTempC: 7,
  willRain: false,
  rainTimeText: null,
  outfitWhyWeatherNote: '',
  morningRainSegment: false,
  afternoonRainSegment: false,
  eveningRainSegment: false,
  isWindy: false,
  summaryText: '',
  fromOpenMeteo: true,
  mainChipTempC: 3,
  mainChipBasis: 'test',
  mainChipHour: 8,
  briefingMorningCondition: '',
  briefingAfternoonCondition: '',
  briefingEveningCondition: '',
  outfitHours: hours,
);

void main() {
  test(
    'Open-Meteo response keeps numeric decision fields on the correct dates',
    () async {
      Uri? called;
      final service = HourlyWeatherService(
        forecastGet: (uri) async {
          called = uri;
          return http.Response(
            jsonEncode({
              'hourly': {
                'time': ['2026-12-08T08:00', '2026-12-09T08:00'],
                'temperature_2m': [3, 5],
                'apparent_temperature': [-2, 1],
                'wind_speed_10m': [22, 12],
                'wind_gusts_10m': [45, 28],
                'precipitation_probability': [90, 0],
                'precipitation': [1.2, 0],
                'rain': [0.8, 0],
                'snowfall': [0.3, 0],
                'weather_code': [71, 2],
              },
            }),
            200,
          );
        },
      );
      final result = await service.getOpenMeteoForCoordinatesAndDates(
        latitude: 48,
        longitude: 18,
        dates: [DateTime(2026, 12, 8), DateTime(2026, 12, 9)],
      );
      expect(
        called!.queryParameters['hourly'],
        allOf(
          contains('apparent_temperature'),
          contains('wind_gusts_10m'),
          contains('precipitation_probability'),
          contains('snowfall'),
        ),
      );
      final wed = result['2026-12-09']!.outfitHours.single;
      final tue = result['2026-12-08']!.outfitHours.single;
      expect([tue.feelsLikeC, tue.gustKmh, tue.snowCm], [-2, 45, 0.3]);
      expect([wed.feelsLikeC, wed.gustKmh, wed.snowCm], [1, 28, 0]);
    },
  );

  test(
    'weather uses actual daytime hours and sends gust, feels-like, rain and snow',
    () {
      final date = DateTime(2026, 12, 8);
      final facts = HomeAiWeatherEvidence(
        snapshot(date, const [
          OutfitWeatherHour(hour: 4, temperatureC: -8),
          OutfitWeatherHour(
            hour: 8,
            temperatureC: 3,
            feelsLikeC: -2,
            windKmh: 22,
            gustKmh: 45,
          ),
          OutfitWeatherHour(
            hour: 16,
            temperatureC: 6,
            feelsLikeC: 3,
            precipitationPercent: 75,
            precipitationMm: 0.8,
            rainMm: 0.6,
            snowCm: 0.2,
            weatherCode: 71,
          ),
        ]),
        now: DateTime(2026, 12, 8, 8, 2),
      );
      expect(facts.coldestFeelsLike, -2);
      expect(facts.needsClosedFootwear, isTrue);
      expect(facts.windy, isTrue);
      expect(facts.wet, isTrue);
      final request = HomeAiDayInput(date: date, forecast: facts).toMap();
      expect((request['hours'] as List).map((h) => h['hour']), [8, 16]);
      expect((request['hours'] as List).last, containsPair('snowCm', 0.2));
      expect((request['hours'] as List).first, containsPair('gustKmh', 45));
      expect(
        request.keys,
        isNot(contains(anyOf('cityName', 'latitude', 'longitude'))),
      );
    },
  );

  test('mesh does not jump from bad to good at 3C or in cold wind/rain', () {
    const cases = [
      V2CandidateMatrixContext(tempC: 3),
      V2CandidateMatrixContext(tempC: 7, feelsLikeC: 2),
      V2CandidateMatrixContext(tempC: 6, isWindy: true),
      V2CandidateMatrixContext(tempC: 8, isRainy: true),
    ];
    for (final context in cases) {
      expect(
        HomeEverydayCandidatesV2.isWeatherEligible(mesh.item, context),
        isFalse,
      );
      expect(
        HomeDailyPlanPolicy.validateExactSelection(
          proposed: ['shirt-a', 'jeans', 'mesh'],
          wardrobe: [shirtA, jeans, boots, mesh],
          context: context,
        ),
        isNull,
      );
    }
    expect(
      HomeEverydayCandidatesV2.isWeatherEligible(
        mesh.item,
        const V2CandidateMatrixContext(tempC: 16),
      ),
      isTrue,
    );
  });

  test(
    'exact AI choice remains exact; no slipping in a blocked tee or unknown item',
    () {
      final wardrobe = [shirtA, shirtB, jeans, boots, mesh];
      const context = V2CandidateMatrixContext(tempC: 3);
      final valid = HomeDailyPlanPolicy.validateExactSelection(
        proposed: ['shirt-b', 'jeans', 'boots'],
        wardrobe: wardrobe,
        context: context,
        excluded: {'shirt-a'},
      );
      expect(ids(valid!), {'shirt-b', 'jeans', 'boots'});
      for (final invalid in [
        ['shirt-a', 'jeans', 'boots'],
        ['invented', 'jeans', 'boots'],
        ['shirt-b', 'jeans', 'jeans', 'boots'],
        ['shirt-b', 'jeans'],
      ]) {
        expect(
          HomeDailyPlanPolicy.validateExactSelection(
            proposed: invalid,
            wardrobe: wardrobe,
            context: context,
            excluded: {'shirt-a'},
          ),
          isNull,
        );
      }
    },
  );

  test('an unavailable provider response does not become an outfit', () {
    final response = HomeAiComposerService.decode(
      [
        {'date': '2026-12-08', 'status': 'no_suitable_outfit', 'itemIds': []},
        {
          'date': '2026-12-09',
          'status': 'ok',
          'itemIds': ['shirt-a', 'boots'],
        },
        {
          'date': '2026-12-10',
          'status': 'ok',
          'itemIds': ['boots', 'boots'],
        },
        {
          'date': '2026-12-11',
          'status': 'ok',
          'itemIds': ['shirt-b', 'boots'],
        },
      ],
      {'2026-12-08', '2026-12-09', '2026-12-10'},
    );
    expect(response.keys, ['2026-12-09']);
  });
}
