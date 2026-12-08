import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/home_ready_plan_store.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_daily_plan_policy.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'home_everyday_candidates_v2_test.dart'
    show shirtA, shirtB, jeans, boots, mesh, cold, piece, ids, signature;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('the same two calendar keys survive the midnight rollover', () {
    final before = HomeDailyPlanPolicy.window(DateTime(2026, 12, 31, 23, 59));
    final after = HomeDailyPlanPolicy.window(DateTime(2027, 1, 1, 0, 0));
    expect(after[0], before[1]);
    expect(after[1], before[2]);
    expect(after[2], DateTime(2027, 1, 3));
    final dst = HomeDailyPlanPolicy.window(DateTime(2027, 3, 27, 23));
    expect(dst.map((d) => d.day), [27, 28, 29]);
    expect(dst.every((d) => d.hour == 0), isTrue);
  });

  test(
    'cached outfit and same-day weather follow the date, for this user only',
    () async {
      SharedPreferences.setMockInitialValues({});
      HomeReadyPlanStore.initialize(await SharedPreferences.getInstance());
      await HomeReadyPlanStore.write('a', {
        '2027-01-01': {
          'items': ['shirt-a', 'boots'],
          'weather': {'tempC': -4},
        },
        '2027-01-02': {
          'items': ['shirt-b', 'boots'],
          'weather': {'tempC': -7},
        },
      });
      final next = HomeDailyPlanPolicy.window(DateTime(2027, 1, 1));
      final recovered = HomeReadyPlanStore.read('a');
      expect(recovered[next[0].toIso8601String().substring(0, 10)], {
        'items': ['shirt-a', 'boots'],
        'weather': {'tempC': -4},
      });
      expect(recovered[next[1].toIso8601String().substring(0, 10)]?['items'], [
        'shirt-b',
        'boots',
      ]);
      expect(HomeReadyPlanStore.read('b'), isEmpty);
    },
  );

  test(
    'two tees rotate A/B/A without throwing out good winter shoes or jeans',
    () {
      final wardrobe = [shirtA, shirtB, jeans, boots, mesh];
      final first = HomeDailyPlanPolicy.choose(
        wardrobe: wardrobe,
        context: cold,
      )!;
      final firstTee = ids(first).firstWhere((id) => id.startsWith('shirt'));
      final second = HomeDailyPlanPolicy.choose(
        wardrobe: wardrobe,
        context: cold,
        adjacentTees: {firstTee},
        adjacentShoes: {'boots'},
        adjacentSignatures: {signature(first)},
      )!;
      final secondTee = ids(second).firstWhere((id) => id.startsWith('shirt'));
      expect(secondTee, isNot(firstTee));
      expect(ids(second), containsAll(['jeans', 'boots']));
      expect(ids(second), isNot(contains('mesh')));
      final third = HomeDailyPlanPolicy.choose(
        wardrobe: wardrobe,
        context: cold,
        adjacentTees: {secondTee},
      )!;
      expect(ids(third), contains(firstTee));
    },
  );

  test(
    'one tee cannot leak back through the fallback; a suitable shirt can win',
    () {
      final wardrobe = [shirtA, jeans, boots];
      expect(
        HomeDailyPlanPolicy.choose(
          wardrobe: wardrobe,
          context: cold,
          adjacentTees: {'shirt-a'},
        ),
        isNull,
      );
      final buttonUp = piece('button-up', 'casual_shirt', 'upper_body', 5);
      expect(
        ids(
          HomeDailyPlanPolicy.choose(
            wardrobe: [...wardrobe, buttonUp],
            context: cold,
            adjacentTees: {'shirt-a'},
          )!,
        ),
        contains('button-up'),
      );
      expect(HomeDailyPlanPolicy.isTee('long_sleeve_t_shirt'), isTrue);
      expect(HomeDailyPlanPolicy.isTee('crewneck_sweatshirt'), isFalse);
    },
  );

  test('only useful forecast changes can request another outfit', () {
    HomeForecastChange? change({
      int c = 15,
      bool rain = false,
      bool wind = false,
    }) => HomeDailyPlanPolicy.forecastChange(
      beforeC: 15,
      latestC: c,
      beforeRain: false,
      latestRain: rain,
      beforeWind: false,
      latestWind: wind,
    );
    expect(change(c: 16), isNull);
    expect(change(c: 12), isNull);
    expect(change(c: 11), HomeForecastChange.colder);
    expect(change(c: 20), HomeForecastChange.warmer);
    expect(change(rain: true), HomeForecastChange.rain);
    expect(change(wind: true), HomeForecastChange.wind);
  });
}
