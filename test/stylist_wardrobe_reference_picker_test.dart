import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/stylist_wardrobe_reference_picker.dart';
import 'package:outfitofTheDay/domain/wardrobe_v2/wardrobe_ontology_v2.dart';

Map<String, dynamic> item(
  String id,
  String type, [
  Map<String, dynamic> extra = const {},
]) => {'id': id, 'name': id, 'canonicalType': type, ...extra};

final wardrobe = [
  item('Shoes', 'sneakers'),
  item('Red tee', 't_shirt', {
    'category': 'cizmy',
    'colors': ['červená'],
  }),
  item('Shorts B', 'shorts'),
  item('Hoodie', 'hoodie'),
  item('Long sleeve', 'long_sleeve_t_shirt'),
  item('Blue tee', 't_shirt'),
  item('Shorts A', 'shorts'),
  item('Unknown piece', 'unknown_type', {
    'category': 'not_a_known_category',
    'imageUrl': 'https://example.test/original.jpg',
  }),
  {
    'id': 'Legacy tee',
    'name': 'Legacy tee',
    'categoryKey': 'tricka_topy',
    'subCategoryKey': 'tricko',
  },
];
Finder row(String id) => find.byKey(ValueKey('wardrobe-reference-$id'));
Finder heading(String key) => find.byKey(ValueKey(key));

Future<void> openPicker(
  WidgetTester tester,
  List<Map<String, dynamic>> items, {
  List<Map<String, dynamic>> selected = const [],
  ValueChanged<List<Map<String, dynamic>>?>? onResult,
}) async {
  await tester.runAsync(WardrobeOntologyV2.load);
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(
        body: Builder(
          builder: (context) => TextButton(
            onPressed: () async {
              final result =
                  await showModalBottomSheet<List<Map<String, dynamic>>>(
                    context: context,
                    isScrollControlled: true,
                    builder: (_) => StylistWardrobeReferencePicker(
                      loadItems: () async => items,
                      selected: selected,
                    ),
                  );
              onResult?.call(result);
            },
            child: const Text('Open picker'),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('Open picker'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'canonical and legacy records are grouped in wardrobe order, not document order',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(600, 1500);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      await openPicker(tester, wardrobe);
      expect(heading('category-tricka_topy'), findsOneWidget);
      expect(heading('subcategory-tricka_topy-tricko'), findsOneWidget);
      expect(
        heading('subcategory-tricka_topy-tricko_dlhy_rukav'),
        findsOneWidget,
      );
      final top = tester
          .getTopLeft(heading('subcategory-tricka_topy-tricko'))
          .dy;
      final long = tester
          .getTopLeft(heading('subcategory-tricka_topy-tricko_dlhy_rukav'))
          .dy;
      for (final id in ['Red tee', 'Blue tee', 'Legacy tee']) {
        final y = tester.getTopLeft(row(id)).dy;
        expect(y, greaterThan(top));
        expect(y, lessThan(long));
      }
      expect(tester.getTopLeft(row('Long sleeve')).dy, greaterThan(long));
      await tester.scrollUntilVisible(
        row('Shorts A'),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      expect(heading('category-sortky_sukne'), findsOneWidget);
      expect(row('Shorts B'), findsOneWidget);
      await tester.scrollUntilVisible(
        row('Unknown piece'),
        250,
        scrollable: find.byType(Scrollable).last,
      );
      expect(heading('category-__other__'), findsOneWidget);
      expect(
        find.descendant(of: row('Unknown piece'), matching: find.byType(Image)),
        findsNothing,
      );
    },
  );

  testWidgets(
    'search group labels and colors preserves selection across filters and enforces six',
    (tester) async {
      final items = [
        for (var index = 0; index < 7; index++)
          item('tee $index', 't_shirt', {
            'colors': ['červená'],
          }),
        item('Shorts', 'shorts'),
      ];
      List<Map<String, dynamic>>? result;
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(600, 1800);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      await openPicker(
        tester,
        items,
        selected: [items.first],
        onResult: (value) => result = value,
      );
      await tester.enterText(find.byType(TextField), 'červená');
      await tester.pumpAndSettle();
      expect(row('Shorts'), findsNothing);
      expect(tester.widget<CheckboxListTile>(row('tee 0')).value, isTrue);
      for (var index = 1; index < 6; index++)
        await tester.tap(row('tee $index'));
      await tester.pumpAndSettle();
      expect(tester.widget<CheckboxListTile>(row('tee 6')).onChanged, isNull);
      await tester.enterText(find.byType(TextField), 'šortky');
      await tester.pumpAndSettle();
      expect(row('Shorts'), findsOneWidget);
      expect(tester.widget<CheckboxListTile>(row('Shorts')).onChanged, isNull);
      expect(find.text('Priložiť (6/6)'), findsOneWidget);
      await tester.tap(
        find.byKey(const ValueKey('stylist-confirm-wardrobe-references')),
      );
      await tester.pumpAndSettle();
      expect(result!.map((item) => item['id']), [
        for (var i = 0; i < 6; i++) 'tee $i',
      ]);
    },
  );
}
