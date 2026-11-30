import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/wardrobe_arc_cover_flow.dart';

WardrobeArcCoverFlowItem _item({
  required String id,
  required String title,
  required VoidCallback onOpen,
  required VoidCallback onLongPress,
}) => WardrobeArcCoverFlowItem(
  id: id,
  title: title,
  subtitle: 'Mikina',
  imageUrl: null,
  usesTransparentCutout: false,
  onOpen: onOpen,
  onLongPress: onLongPress,
);

Widget _host({required List<WardrobeArcCoverFlowItem> items}) {
  return MaterialApp(
    home: Scaffold(
      body: SizedBox(
        width: 390,
        height: 600,
        child: WardrobeArcCoverFlow(items: items, resetKey: 'hoodies'),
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
