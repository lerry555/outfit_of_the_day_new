import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/flexible_candidate_matrix_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_daily_plan_policy.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/home_everyday_candidates_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_item_v2.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_v2_resolver.dart';

WardrobeItemV2 _item({
  required String type,
  required String family,
  required List<String> slots,
  required int warmth,
  required int formality,
  required List<String> seasons,
}) => WardrobeItemV2(
  canonicalType: type,
  canonicalFamily: family,
  bodySlots: slots,
  layerPosition: slots.contains('feet') ? 'not_applicable' : 'base',
  outfitFunctions: const [],
  colorProfile: const ColorProfileV2(
    primary: SemanticColorV2(family: 'black'),
    metalTone: 'none',
    hardwareTone: 'none',
  ),
  formality: formality,
  styles: const [],
  occasionFit: const [],
  seasons: seasons,
  warmth: warmth,
  attributes: const {},
  fieldSources: const {'canonicalType': 'fixture'},
  fieldConfidence: const {'canonicalType': 1.0},
  userOverrideFields: const [],
);

ResolvedWardrobeItemV2 _resolved(String id, WardrobeItemV2 item) =>
    ResolvedWardrobeItemV2(itemId: id, item: item, raw: {'id': id});

ResolvedWardrobeItemV2 piece(String id, String type, String slot, int warmth) =>
    _resolved(
      id,
      _item(
        type: type,
        family: slot,
        slots: [slot],
        warmth: warmth,
        formality: 3,
        seasons: const ['celoročne'],
      ),
    );

final shirtA = piece('shirt-a', 't_shirt', 'upper_body', 3);
final shirtB = piece('shirt-b', 't_shirt', 'upper_body', 3);
final shirtC = piece('shirt-c', 't_shirt', 'upper_body', 3);
final jeans = piece('jeans', 'jeans', 'lower_body', 5);
final sweats = piece('sweats', 'sweatpants', 'lower_body', 6);
final shorts = piece('shorts', 'denim_shorts', 'lower_body', 2);
final boots = piece('boots', 'winter_boots', 'feet', 9);
final mesh = piece('mesh', 'running_shoes', 'feet', 3);
const cold = V2CandidateMatrixContext(tempC: -2);
const warm = V2CandidateMatrixContext(tempC: 29);

Set<String> ids(V2FlexibleCandidate candidate) =>
    candidate.outfit.items.map((item) => item.itemId).toSet();
String signature(V2FlexibleCandidate candidate) =>
    (ids(candidate).toList()..sort()).join('|');

ResolvedWardrobeItemV2 layered(
  String id,
  String type,
  String position,
  int warmth, {
  List<String> seasons = const [],
  List<String> functions = const [],
  Map<String, Object> attributes = const {},
}) {
  final base = piece(id, type, 'upper_body', warmth);
  return _resolved(
    id,
    WardrobeItemV2.fromMap({
      ...base.item.toMap(),
      'layerPosition': position,
      'seasons': seasons,
      'outfitFunctions': functions,
      'attributes': attributes,
    }),
  );
}

void main() {
  test('a summer tee can be a base layer in cold rain', () {
    final tee = layered('summer-tee', 't_shirt', 'base', 3, seasons: ['leto']);
    final fleece = layered('fleece', 'fleece', 'mid', 7);
    final shell = layered('rain-shell', 'rain_shell', 'shell', 4);
    final track = layered(
      'track',
      'track_jacket',
      'outer',
      4,
      seasons: ['jar', 'leto', 'jeseň'],
      functions: ['weather_protection'],
      attributes: {'material_feel': 'light polyester'},
    );
    const wet = V2CandidateMatrixContext(
      tempC: 0,
      feelsLikeC: -3,
      isRainy: true,
      weatherProtectionRequired: true,
      optionalUpperLayerRequested: true,
    );
    final core = [tee, fleece, jeans, boots];
    final wardrobe = [...core, shell, track];
    final candidates = HomeEverydayCandidatesV2.generate(
      wardrobe: wardrobe,
      context: wet,
    );
    expect(candidates, isNotEmpty);
    for (final candidate in candidates) {
      expect(
        ids(candidate),
        containsAll(['summer-tee', 'fleece', 'rain-shell']),
      );
      expect(ids(candidate), isNot(contains('track')));
    }
    expect(
      HomeDailyPlanPolicy.validateExactSelection(
        proposed: [...core.map((item) => item.itemId), track.itemId],
        wardrobe: wardrobe,
        context: wet,
      ),
      isNull,
    );
    expect(
      HomeDailyPlanPolicy.validateExactSelection(
        proposed: [...core.map((item) => item.itemId), shell.itemId],
        wardrobe: wardrobe,
        context: wet,
      ),
      isNotNull,
    );
    expect(
      HomeEverydayCandidatesV2.generate(
        wardrobe: [...core, track],
        context: wet,
      ),
      isEmpty,
    );
    expect(
      HomeEverydayCandidatesV2.isWeatherEligible(
        track.item,
        const V2CandidateMatrixContext(tempC: 16),
      ),
      isTrue,
      reason: 'A track jacket is still useful in dry mild weather',
    );
  });

  test('generic tags do not make absorbent outer layers weatherproof', () {
    final taggedKnit = layered(
      'knit',
      'jacket',
      'outer',
      7,
      functions: ['weather_protection'],
      attributes: {'materialAppearance': 'hladký športový úplet'},
    );
    final windbreaker = layered(
      'windbreaker',
      'windbreaker',
      'shell',
      4,
      functions: ['weather_protection'],
    );
    final rainTreated = layered(
      'treated',
      'track_jacket',
      'outer',
      5,
      attributes: {'waterResistance': 'water resistant'},
    );
    const wet = V2CandidateMatrixContext(isRainy: true);
    const windy = V2CandidateMatrixContext(isWindy: true);
    expect(
      HomeEverydayCandidatesV2.canProtectFromWeather(taggedKnit.item, wet),
      isFalse,
    );
    expect(
      HomeEverydayCandidatesV2.canProtectFromWeather(windbreaker.item, wet),
      isFalse,
    );
    expect(
      HomeEverydayCandidatesV2.canProtectFromWeather(windbreaker.item, windy),
      isTrue,
    );
    expect(
      HomeEverydayCandidatesV2.canProtectFromWeather(rainTreated.item, wet),
      isTrue,
    );
  });

  test('Home blocks two real sweat layers even if one is stored as outer', () {
    final hoodie = layered('hoodie', 'hoodie', 'mid', 6);
    final second = layered('zip', 'zip_hoodie', 'outer', 5);
    final jacket = layered('jacket', 'bomber_jacket', 'outer', 5);
    final trainers = piece('trainers', 'sneakers', 'feet', 4);
    final wardrobe = [shirtA, jeans, trainers, hoodie, second, jacket];
    const mild = V2CandidateMatrixContext(tempC: 12, homeWeatherFirst: true);
    final candidates = HomeEverydayCandidatesV2.generate(
      wardrobe: wardrobe,
      context: mild,
    );
    expect(candidates, isNotEmpty);
    expect(
      candidates.every(
        (candidate) => !ids(candidate).containsAll(['hoodie', 'zip']),
      ),
      isTrue,
    );
    expect(
      HomeDailyPlanPolicy.validateExactSelection(
        proposed: ['shirt-a', 'jeans', 'trainers', 'hoodie', 'zip'],
        wardrobe: wardrobe,
        context: mild,
      ),
      isNull,
    );
    expect(
      HomeDailyPlanPolicy.validateExactSelection(
        proposed: ['shirt-a', 'jeans', 'trainers', 'jacket'],
        wardrobe: wardrobe,
        context: mild,
      ),
      isNotNull,
    );
  });

  test(
    'near freezing Chelsea yields to real winter insulation, not its generic tag',
    () {
      final hoodie = layered('hoodie', 'hoodie', 'mid', 6);
      final track = layered(
        'chelsea',
        'track_jacket',
        'outer',
        4,
        functions: ['weather_protection'],
        attributes: {'material_feel': 'hladký športový úplet'},
      );
      final hiTec = layered(
        'hi-tec',
        'winter_jacket',
        'outer',
        8,
        functions: ['weather_protection'],
      );
      final wardrobe = [shirtA, jeans, boots, hoodie, track, hiTec];
      const wet = V2CandidateMatrixContext(
        tempC: 0,
        feelsLikeC: -2,
        isRainy: true,
        weatherProtectionRequired: true,
        homeWeatherFirst: true,
      );
      final candidate = HomeDailyPlanPolicy.choose(
        wardrobe: wardrobe,
        context: wet,
      );
      expect(candidate, isNotNull);
      expect(ids(candidate!), containsAll(['hi-tec', 'hoodie']));
      expect(ids(candidate), isNot(contains('chelsea')));
      expect(
        HomeDailyPlanPolicy.validateExactSelection(
          proposed: ['shirt-a', 'jeans', 'boots', 'hoodie', 'chelsea'],
          wardrobe: wardrobe,
          context: wet,
        ),
        isNull,
      );
    },
  );

  test('mild rain and one cold hour do not require heavy winter gear', () {
    final hoodie = layered('hoodie', 'hoodie', 'mid', 6);
    final hiTec = layered('hi-tec', 'winter_jacket', 'outer', 8);
    final trainers = piece('trainers', 'sneakers', 'feet', 4);
    final wardrobe = [shirtA, jeans, trainers, boots, hoodie, hiTec];
    const mildWet = V2CandidateMatrixContext(
      tempC: 12,
      feelsLikeC: 12,
      homeLowestFeelsLikeC: 1,
      isRainy: true,
      isWindy: true,
      homeWeatherFirst: true,
    );
    final candidate = HomeDailyPlanPolicy.choose(
      wardrobe: wardrobe,
      context: mildWet,
    );
    expect(candidate, isNotNull);
    expect(ids(candidate!), containsAll(['hoodie', 'trainers']));
    expect(ids(candidate), isNot(contains(anyOf('hi-tec', 'boots'))));
  });

  test('Home favors everyday jeans and boots over warm sportswear', () {
    final results = HomeEverydayCandidatesV2.generate(
      wardrobe: [shirtA, sweats, shorts, mesh, boots, jeans],
      context: cold,
    );
    expect(results, isNotEmpty);
    for (final result in results) {
      expect(ids(result), containsAll(['jeans', 'boots']));
      expect(ids(result), isNot(contains(anyOf('sweats', 'shorts', 'mesh'))));
    }
  });

  test('repeated New outfit reuses lower and footwear while rotating tops', () {
    final wardrobe = [
      shirtA,
      shirtB,
      shirtC,
      jeans,
      sweats,
      shorts,
      mesh,
      boots,
    ];
    final seen = <String>{};
    var previous = <String>{};
    for (var turn = 0; turn < 3; turn++) {
      final results = HomeEverydayCandidatesV2.generate(
        wardrobe: wardrobe,
        context: cold,
        rotationExcluded: previous,
        rejectedSignatures: seen,
        allowReuse: turn > 0,
      );
      expect(results, isNotEmpty);
      final result = results.first;
      expect(ids(result), containsAll(['jeans', 'boots']));
      expect(seen.add(signature(result)), isTrue);
      previous = ids(result);
    }
    expect(
      HomeEverydayCandidatesV2.generate(
        wardrobe: wardrobe,
        context: cold,
        rotationExcluded: previous,
        rejectedSignatures: seen,
        allowReuse: true,
      ),
      isEmpty,
    );
  });

  test(
    'never rescues shorts or light running shoes at freezing temperatures',
    () {
      for (final wardrobe in [
        [shirtA, shorts, boots],
        [shirtA, jeans, mesh],
        [shirtA, sweats, boots],
      ]) {
        expect(
          HomeEverydayCandidatesV2.generate(wardrobe: wardrobe, context: cold),
          isEmpty,
        );
      }
    },
  );

  test(
    'weather rather than month decides: shorts and sneakers on a hot day',
    () {
      final results = HomeEverydayCandidatesV2.generate(
        wardrobe: [shirtA, shorts, boots, mesh],
        context: warm,
      );
      expect(results, isNotEmpty);
      expect(ids(results.first), containsAll(['shorts', 'mesh']));
    },
  );

  test(
    'sport bottom is still possible with appropriate shoes in sparse wardrobe',
    () {
      final results = HomeEverydayCandidatesV2.generate(
        wardrobe: [shirtA, sweats, mesh],
        context: const V2CandidateMatrixContext(tempC: 16),
      );
      expect(results, isNotEmpty);
      expect(ids(results.first), containsAll(['sweats', 'mesh']));
    },
  );
}
