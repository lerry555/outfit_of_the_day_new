import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/wardrobe_arc_cover_flow.dart';

WardrobeArcCoverFlowItem _item({
  required String id,
  required String title,
  required VoidCallback onOpen,
  required VoidCallback onLongPress,
  bool preparingCatalog = false,
  bool catalogFailed = false,
}) => WardrobeArcCoverFlowItem(
  id: id,
  title: title,
  subtitle: 'Mikina',
  imageUrl: null,
  usesTransparentCutout: false,
  preparingCatalog: preparingCatalog,
  catalogFailed: catalogFailed,
  onOpen: onOpen,
  onLongPress: onLongPress,
);

Widget _host({
  required List<WardrobeArcCoverFlowItem> items,
  bool showroom = false,
  bool showCaption = true,
}) {
  return MaterialApp(
    home: Scaffold(
      body: SizedBox(
        width: 390,
        height: 600,
        child: WardrobeArcCoverFlow(
          items: items,
          resetKey: 'hoodies',
          extendGlassToFooter: showroom,
          showCaption: showCaption,
        ),
      ),
    ),
  );
}

Widget _hostWithResetKey({
  required List<WardrobeArcCoverFlowItem> items,
  required String resetKey,
}) {
  return MaterialApp(
    home: Scaffold(
      body: SizedBox(
        width: 390,
        height: 600,
        child: WardrobeArcCoverFlow(items: items, resetKey: resetKey),
      ),
    ),
  );
}

void main() {
  testWidgets('clean showroom hides the caption without losing item access', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    var opened = false;
    await tester.pumpWidget(
      _host(
        showroom: true,
        showCaption: false,
        items: [
          _item(
            id: 'shirt',
            title: 'Čierne tričko',
            onOpen: () => opened = true,
            onLongPress: () {},
          ),
        ],
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Čierne tričko'), findsNothing);
    expect(find.bySemanticsLabel('Čierne tričko'), findsOneWidget);
    await tester.tap(find.byType(PageView));
    expect(opened, isTrue);
    semantics.dispose();
  });

  testWidgets(
    'showroom has no side arrows and can still swipe in both directions',
    (tester) async {
      await tester.pumpWidget(
        _host(
          showroom: true,
          items: [
            for (final title in ['Prvý', 'Druhý', 'Tretí'])
              _item(id: title, title: title, onOpen: () {}, onLongPress: () {}),
          ],
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Prvý'), findsOneWidget);
      final carousel = find.byType(WardrobeArcCoverFlow);
      expect(
        find.descendant(of: carousel, matching: find.byType(Opacity)),
        findsNothing,
      );
      expect(find.byTooltip('Nasledujúci kúsok'), findsNothing);
      expect(find.byTooltip('Predchádzajúci kúsok'), findsNothing);
      expect(find.byIcon(Icons.chevron_left), findsNothing);
      expect(find.byIcon(Icons.chevron_right), findsNothing);
      final pageView = find.byType(PageView);
      await tester.timedDrag(
        pageView,
        const Offset(-75, 0),
        const Duration(milliseconds: 650),
      );
      await tester.pumpAndSettle();
      expect(find.text('Druhý'), findsOneWidget);
      await tester.timedDrag(
        pageView,
        const Offset(75, 0),
        const Duration(milliseconds: 650),
      );
      await tester.pumpAndSettle();
      expect(find.text('Prvý'), findsOneWidget);
    },
  );

  testWidgets('failed catalogue photo shows a message without a spinner', (
    tester,
  ) async {
    await tester.pumpWidget(
      _host(
        items: [
          _item(
            id: 'failed',
            title: 'Tepláky',
            onOpen: () {},
            onLongPress: () {},
            catalogFailed: true,
          ),
        ],
      ),
    );
    expect(
      find.text('Katalógovú fotku sa nepodarilo vytvoriť'),
      findsOneWidget,
    );
    expect(find.byType(CircularProgressIndicator), findsNothing);
  });

  testWidgets('catalog status belongs only to the centered pending garment', (
    tester,
  ) async {
    final items = [
      _item(
        id: 'pending',
        title: 'Tepláky',
        onOpen: () {},
        onLongPress: () {},
        preparingCatalog: true,
      ),
      _item(id: 'done', title: 'Mikina', onOpen: () {}, onLongPress: () {}),
    ];
    await tester.pumpWidget(_hostWithResetKey(items: items, resetKey: 'one'));
    final label = find.text('Prebieha vytváranie katalógovej fotky');
    expect(label, findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    await tester.pumpWidget(
      _hostWithResetKey(items: items.reversed.toList(), resetKey: 'two'),
    );
    await tester.pumpAndSettle();
    expect(label, findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);
  });

  test('arc physics bounds a fling to three garments', () {
    expect(WardrobeArcCoverFlowPhysics.maxFlingItems, 3);
  });

  DragEndDetails dragEnd(double horizontalVelocity) => DragEndDetails(
    velocity: Velocity(pixelsPerSecond: Offset(horizontalVelocity, 0)),
    primaryVelocity: horizontalVelocity,
  );

  test('slow, medium and fast flicks select one, two and three items', () {
    expect(
      WardrobeArcCoverFlowPhysics.targetPageForDragEnd(
        currentPage: 10000,
        details: dragEnd(-350),
        dragDistance: -28,
      ),
      10001,
    );
    expect(
      WardrobeArcCoverFlowPhysics.targetPageForDragEnd(
        currentPage: 10000,
        details: dragEnd(-1000),
        dragDistance: -40,
      ),
      10002,
    );
    expect(
      WardrobeArcCoverFlowPhysics.targetPageForDragEnd(
        currentPage: 10000,
        details: dragEnd(-2800),
        dragDistance: -60,
      ),
      10003,
    );
  });

  test('rightward flick keeps the correct cyclic direction and cap', () {
    expect(
      WardrobeArcCoverFlowPhysics.targetPageForDragEnd(
        currentPage: 10000,
        details: dragEnd(3200),
        dragDistance: 80,
      ),
      9997,
    );
    expect(WardrobeArcCoverFlowPhysics.cyclicItemIndex(10003, 3), 1);
    expect(WardrobeArcCoverFlowPhysics.cyclicItemIndex(9999, 3), 0);
  });

  test(
    'preload keeps a small cyclic neighborhood and looks ahead by direction',
    () {
      expect(
        wardrobeCoverFlowPreloadIndexes(itemCount: 8, centerIndex: 0),
        unorderedEquals([0, 7, 1]),
      );
      expect(
        wardrobeCoverFlowPreloadIndexes(
          itemCount: 8,
          centerIndex: 4,
          direction: 1,
        ),
        unorderedEquals([4, 3, 5, 6]),
      );
      expect(
        wardrobeCoverFlowPreloadIndexes(
          itemCount: 8,
          centerIndex: 0,
          direction: -1,
        ),
        unorderedEquals([0, 7, 1, 6]),
      );
    },
  );

  test('preload never expands to the entire wardrobe', () {
    final preload = wardrobeCoverFlowPreloadIndexes(
      itemCount: 46,
      centerIndex: 12,
      direction: 1,
    );
    expect(preload.length, 4);
    expect(preload, containsAll([12, 11, 13, 14]));
  });

  test('wind impulse is visible for ordinary flicks and bounded to 35%', () {
    expect(wardrobeCoverFlowWindStrengthForScrollDelta(0), 0);
    expect(wardrobeCoverFlowWindStrengthForScrollDelta(3), greaterThan(0));
    expect(
      wardrobeCoverFlowWindStrengthForScrollDelta(16),
      closeTo(0.35, 0.001),
    );
    expect(wardrobeCoverFlowWindStrengthForScrollDelta(200), 0.35);
  });

  testWidgets('renders a neutral empty state', (tester) async {
    await tester.pumpWidget(_host(items: const []));

    expect(find.text('V tejto kategórii zatiaľ nič nemáš.'), findsOneWidget);
  });

  testWidgets('opens the centered garment and exposes long-press action', (
    tester,
  ) async {
    var opens = 0;
    var longPresses = 0;
    await tester.pumpWidget(
      _host(
        items: [
          _item(
            id: 'hoodie-1',
            title: 'Chelsea mikina',
            onOpen: () => opens++,
            onLongPress: () => longPresses++,
          ),
        ],
      ),
    );

    expect(find.text('Chelsea mikina'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.image_not_supported_outlined));
    expect(opens, 1);
    await tester.longPress(find.byIcon(Icons.image_not_supported_outlined));
    expect(longPresses, 1);
  });

  testWidgets('honours reduced-motion accessibility mode', (tester) async {
    await tester.pumpWidget(
      MediaQuery(
        data: const MediaQueryData(disableAnimations: true),
        child: _host(
          items: [
            _item(
              id: 'hoodie-1',
              title: 'Mikina',
              onOpen: () {},
              onLongPress: () {},
            ),
          ],
        ),
      ),
    );

    expect(find.text('Mikina'), findsAtLeastNWidgets(1));
  });

  testWidgets('a changed category reset key returns to its newest first item', (
    tester,
  ) async {
    final firstCategory = [
      _item(
        id: 'latest-shirt',
        title: 'Najnovšie tričko',
        onOpen: () {},
        onLongPress: () {},
      ),
      _item(
        id: 'older-shirt',
        title: 'Staršie tričko',
        onOpen: () {},
        onLongPress: () {},
      ),
    ];
    await tester.pumpWidget(
      _hostWithResetKey(items: firstCategory, resetKey: 'tops|all'),
    );
    expect(find.text('Najnovšie tričko'), findsOneWidget);

    final secondCategory = [
      _item(
        id: 'latest-hoodie',
        title: 'Najnovšia mikina',
        onOpen: () {},
        onLongPress: () {},
      ),
      _item(
        id: 'older-hoodie',
        title: 'Staršia mikina',
        onOpen: () {},
        onLongPress: () {},
      ),
    ];
    await tester.pumpWidget(
      _hostWithResetKey(items: secondCategory, resetKey: 'hoodies|all'),
    );
    await tester.pump();

    expect(find.text('Najnovšia mikina'), findsOneWidget);
  });
}
