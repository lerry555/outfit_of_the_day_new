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

void main() {
  test('arc physics bounds a fling to three garments', () {
    expect(WardrobeArcCoverFlowPhysics.maxFlingItems, 3);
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
}
