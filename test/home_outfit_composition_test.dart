import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:outfitofTheDay/widgets/home/home_outfit_composition.dart';

void main() {
  testWidgets('outfit is one canvas with distinct accessible tap targets', (
    tester,
  ) async {
    for (final (width, layered) in [(180.0, false), (235.0, true)]) {
      HomeOutfitPiece? tapped;
      final roles = [
        HomeOutfitPiece.top,
        HomeOutfitPiece.bottom,
        HomeOutfitPiece.shoes,
        if (layered) HomeOutfitPiece.outerwear,
      ];
      await tester.pumpWidget(
        MaterialApp(
          home: Center(
            child: SizedBox(
              key: const ValueKey('canvas'),
              width: width,
              height: 260,
              child: HomeOutfitComposition(
                pieces: {
                  for (final role in roles)
                    role: GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => tapped = role,
                      child: const SizedBox.expand(),
                    ),
                },
              ),
            ),
          ),
        ),
      );
      final canvas = tester.getRect(find.byKey(const ValueKey('canvas')));
      final boxes = <Rect>[];
      for (final role in roles) {
        final target = find.byKey(ValueKey(role));
        final rect = tester.getRect(target);
        expect(canvas.contains(rect.topLeft), isTrue);
        expect(canvas.contains(rect.bottomRight), isTrue);
        expect(boxes.any((other) => rect.overlaps(other)), isFalse);
        boxes.add(rect);
        await tester.tap(target);
        expect(tapped, role);
      }
      final [top, bottom, shoes, ...layers] = boxes;
      expect(bottom.height, lessThan(canvas.height / 2));
      expect(bottom.top, greaterThan(top.bottom));
      expect(shoes.top, greaterThan(top.bottom));
      expect(bottom.right, lessThan(shoes.left));
      if (layered) {
        expect(layers.single.right, lessThan(top.left));
        expect(layers.single.bottom, closeTo(top.bottom, .001));
      } else {
        expect(top.center.dx, closeTo(canvas.center.dx, .001));
      }
      expect(find.byType(Card), findsNothing);
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('a jacket without a shirt occupies the first row', (
    tester,
  ) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: SizedBox(
          key: ValueKey('canvas'),
          child: HomeOutfitComposition(
            pieces: {
              HomeOutfitPiece.outerwear: SizedBox.expand(),
              HomeOutfitPiece.bottom: SizedBox.expand(),
              HomeOutfitPiece.shoes: SizedBox.expand(),
            },
          ),
        ),
      ),
    );
    final canvas = tester.getRect(find.byKey(const ValueKey('canvas')));
    final jacket = tester.getRect(
      find.byKey(const ValueKey(HomeOutfitPiece.outerwear)),
    );
    expect(jacket.top, closeTo(canvas.top + canvas.height * .04, .001));
    expect(jacket.center.dx, closeTo(canvas.center.dx, .001));
    expect(find.byKey(const ValueKey(HomeOutfitPiece.top)), findsNothing);
  });
}
