import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/flexible_candidate_matrix_v2.dart';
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

void main() {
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
