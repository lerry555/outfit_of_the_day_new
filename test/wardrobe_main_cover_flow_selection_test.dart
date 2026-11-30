import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/screens/wardrobe_screen.dart';

void main() {
  final items = <Map<String, dynamic>>[
    {
      '__id': 'older-shirt',
      'categoryKey': 'tricka_topy',
      'subCategoryKey': 'tricko',
      'createdAtMillis': 1,
    },
    {
      '__id': 'newest-shirt',
      'categoryKey': 'tricka_topy',
      'subCategoryKey': 'tricko',
      'createdAtMillis': 2,
    },
    {
      '__id': 'tank-top',
      'categoryKey': 'tricka_topy',
      'subCategoryKey': 'tielko',
      'createdAtMillis': 3,
    },
    {
      '__id': 'hoodie',
      'categoryKey': 'mikiny',
      'subCategoryKey': 'mikina_klasicka',
      'createdAtMillis': 4,
    },
  ];

  int newestFirst(Map<String, dynamic> a, Map<String, dynamic> b) =>
      (b['createdAtMillis'] as int).compareTo(a['createdAtMillis'] as int);

  test('main Wardrobe opens Tops with the newest shirt first', () {
    final selected = wardrobeMainCoverFlowItems(
      items: items,
      categoryKey: 'tricka_topy',
      subtypeKey: null,
      compare: newestFirst,
    );

    expect(selected.map((item) => item['__id']), [
      'newest-shirt',
      'older-shirt',
      'tank-top',
    ]);
    expect(
      selected.where((item) => item['__id'] == 'newest-shirt'),
      isNotEmpty,
    );
  });

  test('category and subtype changes replace the same carousel data', () {
    final hoodies = wardrobeMainCoverFlowItems(
      items: items,
      categoryKey: 'mikiny',
      subtypeKey: null,
      compare: newestFirst,
    );
    final tanks = wardrobeMainCoverFlowItems(
      items: items,
      categoryKey: 'tricka_topy',
      subtypeKey: 'tielko',
      compare: newestFirst,
    );

    expect(hoodies.map((item) => item['__id']), ['hoodie']);
    expect(tanks.map((item) => item['__id']), ['tank-top']);
  });
}
