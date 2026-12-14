import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/Services/home_ready_plan_store.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/flexible_candidate_matrix_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_daily_plan_policy.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_item_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_v2_resolver.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'home_everyday_candidates_v2_test.dart'
    show shirtA, shirtB, shirtC, jeans, boots, mesh, cold, piece, ids;

ResolvedWardrobeItemV2 layer(
  String id,
  String type,
  String role,
  int warmth, {
  List<String> functions = const [],
}) {
  final base = piece(id, type, 'upper_body', warmth);
  return ResolvedWardrobeItemV2(
    itemId: id,
    item: WardrobeItemV2.fromMap({
      ...base.item.toMap(),
      'layerPosition': role,
      'outfitFunctions': functions,
    }),
    raw: base.raw,
  );
}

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
    'a ten-day gap starts again at the actual date, not the old reserve',
    () {
      final lastOpen = DateTime(2026, 12, 21);
      final oldPlan = HomeDailyPlanPolicy.window(lastOpen);
      final reopen = HomeDailyPlanPolicy.day(lastOpen, 10);
      final newPlan = HomeDailyPlanPolicy.window(reopen);
      expect(newPlan.first, DateTime(2026, 12, 31));
      expect(newPlan.last, DateTime(2027, 1, 2));
      expect(newPlan.toSet().intersection(oldPlan.toSet()), isEmpty);
      expect(
        HomeDailyPlanPolicy.teeRestDates(
          reopen,
        ).toSet().intersection(oldPlan.toSet()),
        isEmpty,
      );
    },
  );

  test('Monday tee rests through Friday and can return Saturday', () {
    final monday = DateTime(2026, 12, 28);
    for (var offset = 1; offset <= 4; offset++) {
      final rest = HomeDailyPlanPolicy.teeRestDates(
        HomeDailyPlanPolicy.day(monday, offset),
      );
      expect(rest, contains(monday));
    }
    expect(
      HomeDailyPlanPolicy.teeRestDates(HomeDailyPlanPolicy.day(monday, 5)),
      isNot(contains(monday)),
    );
  });

  test(
    'six suitable tees do not repeat or automatically return on day five',
    () {
      final tees = [
        shirtA,
        shirtB,
        shirtC,
        piece('shirt-d', 't_shirt', 'upper_body', 3),
        piece('shirt-e', 't_shirt', 'upper_body', 3),
        piece('shirt-f', 't_shirt', 'upper_body', 3),
      ];
      final planned = <DateTime, String>{};
      final monday = DateTime(2026, 12, 28);
      for (var offset = 0; offset < 6; offset++) {
        final date = HomeDailyPlanPolicy.day(monday, offset);
        final blocked = HomeDailyPlanPolicy.teeRestDates(
          date,
        ).map((day) => planned[day]).whereType<String>().toSet();
        final next = HomeDailyPlanPolicy.choose(
          wardrobe: [...tees, jeans, boots, mesh],
          context: cold,
          excludedTees: blocked,
          recentTeeWeights: {
            for (final entry in planned.entries) entry.value: 1,
          },
          adjacentShoes: {'boots'},
        )!;
        expect(ids(next), containsAll(['jeans', 'boots']));
        expect(ids(next), isNot(contains('mesh')));
        planned[date] = ids(next).firstWhere((id) => id.startsWith('shirt'));
      }
      expect(planned.values.toSet(), hasLength(6));
    },
  );

  test('prefers a different hoodie and jacket but keeps both layers', () {
    final firstJacket = layer(
      'jacket-a',
      'winter_jacket',
      'outer',
      8,
      functions: ['weather_protection'],
    );
    final otherJacket = layer(
      'jacket-b',
      'winter_jacket',
      'outer',
      8,
      functions: ['weather_protection'],
    );
    final firstHoodie = layer('hoodie-a', 'hoodie', 'mid', 6);
    final otherHoodie = layer('hoodie-b', 'hoodie', 'mid', 6);
    const rain = V2CandidateMatrixContext(
      tempC: -2,
      isRainy: true,
      weatherProtectionRequired: true,
      optionalUpperLayerRequested: true,
    );
    final core = [shirtB, jeans, boots];
    final first = HomeDailyPlanPolicy.choose(
      wardrobe: [...core, firstJacket, firstHoodie],
      context: rain,
    )!;
    expect(ids(first), containsAll(['hoodie-a', 'jacket-a']));
    final rotated = HomeDailyPlanPolicy.choose(
      wardrobe: [...core, firstJacket, firstHoodie, otherJacket, otherHoodie],
      context: rain,
      recentLayerWeights: {'hoodie-a': 2, 'jacket-a': 2},
    )!;
    expect(ids(rotated), containsAll(['hoodie-b', 'jacket-b']));
    expect(rotated.outfit.completeness.weatherComplete, isTrue);
    final only = HomeDailyPlanPolicy.choose(
      wardrobe: [...core, firstJacket, firstHoodie, otherHoodie],
      context: rain,
      recentLayerWeights: {'hoodie-a': 2, 'jacket-a': 2},
    )!;
    expect(ids(only), containsAll(['jacket-a', 'hoodie-b']));
    expect(only.outfit.completeness.weatherComplete, isTrue);
  });

  test(
    'one tee cannot leak back through the fallback; a suitable shirt can win',
    () {
      final wardrobe = [shirtA, jeans, boots];
      expect(
        HomeDailyPlanPolicy.choose(
          wardrobe: wardrobe,
          context: cold,
          excludedTees: {'shirt-a'},
        ),
        isNull,
      );
      final buttonUp = piece('button-up', 'casual_shirt', 'upper_body', 5);
      expect(
        ids(
          HomeDailyPlanPolicy.choose(
            wardrobe: [...wardrobe, buttonUp],
            context: cold,
            excludedTees: {'shirt-a'},
          )!,
        ),
        contains('button-up'),
      );
      expect(HomeDailyPlanPolicy.isTee('long_sleeve_t_shirt'), isTrue);
      expect(HomeDailyPlanPolicy.isTee('crewneck_sweatshirt'), isFalse);
    },
  );

  group('material variety between consecutive Home days', () {
    const frost = V2CandidateMatrixContext(
      tempC: -2,
      homeWeatherFirst: true,
      optionalUpperLayerRequested: true,
    );
    final jacket = layer('one-jacket', 'winter_jacket', 'outer', 8);
    final hoodieA = layer('hoodie-a', 'hoodie', 'mid', 6);
    final hoodieB = layer('hoodie-b', 'hoodie', 'mid', 6);
    final jeansB = piece('second-jeans', 'jeans', 'lower_body', 5);
    final thinMid = layer('thin-mid', 'sweater', 'mid', 2);
    final shorts = piece('shorts-alt', 'denim_shorts', 'lower_body', 2);
    final sports = piece('sweats-alt', 'sweatpants', 'lower_body', 6);
    final same = ['shirt-a', 'hoodie-a', 'one-jacket', 'jeans', 'boots'];
    final closet = [
      shirtA,
      shirtB,
      hoodieA,
      hoodieB,
      jacket,
      jeans,
      jeansB,
      boots,
      shorts,
      sports,
      thinMid,
    ];

    test('a different tee alone is not enough when both roles can rotate', () {
      final result = HomeDailyPlanPolicy.planVisibleRotation(
        proposed: ['shirt-b', ...same.skip(1)],
        priorDayIds: same.toSet(),
        wardrobe: closet,
        context: frost,
        excluded: {'shirt-a'},
      )!;
      expect(result.repeated, {'hoodie-a', 'jeans'});
      expect(ids(result.candidate), {
        'shirt-b',
        'hoodie-b',
        'one-jacket',
        'second-jeans',
        'boots',
      });
    });

    test('plans the next day before Luna sees it, respecting tee rest', () {
      final result = HomeDailyPlanPolicy.planVisibleRotation(
        proposed: same,
        priorDayIds: same.toSet(),
        wardrobe: closet,
        context: frost,
        excluded: {'shirt-a'},
      )!;
      expect(result.repeated, {'hoodie-a', 'jeans'});
      expect(ids(result.candidate), contains('shirt-b'));
    });

    test('does not rotate into thin layers, shorts or sportswear', () {
      final result = HomeDailyPlanPolicy.planVisibleRotation(
        proposed: ['shirt-b', ...same.skip(1)],
        priorDayIds: same.toSet(),
        wardrobe: closet
            .where((entry) => entry != hoodieB && entry != jeansB)
            .toList(),
        context: frost,
        excluded: {'shirt-a'},
      );
      expect(result, isNull);
    });

    test('a single good alternate is used without dropping other layers', () {
      final result = HomeDailyPlanPolicy.planVisibleRotation(
        proposed: ['shirt-b', ...same.skip(1)],
        priorDayIds: same.toSet(),
        wardrobe: closet.where((entry) => entry != jeansB).toList(),
        context: frost,
        excluded: {'shirt-a'},
      )!;
      expect(result.repeated, {'hoodie-a'});
      expect(
        ids(result.candidate),
        containsAll(['one-jacket', 'jeans', 'boots']),
      );
    });

    test('an already varied outfit is not shuffled again', () {
      expect(
        HomeDailyPlanPolicy.planVisibleRotation(
          proposed: [
            'shirt-b',
            'hoodie-b',
            'one-jacket',
            'second-jeans',
            'boots',
          ],
          priorDayIds: same.toSet(),
          wardrobe: closet,
          context: frost,
          excluded: {'shirt-a'},
        ),
        isNull,
      );
    });
  });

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
