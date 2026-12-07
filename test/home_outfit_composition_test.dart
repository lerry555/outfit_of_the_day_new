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
      expect(boxes[1].height, greaterThan(200));
      expect(boxes[1].left, greaterThan(boxes[0].left));
      expect(boxes[2].top, greaterThan(boxes[0].bottom));
      if (layered) {
        expect(boxes[3].bottom, lessThan(boxes[0].top));
      } else {
        expect(boxes[0].top, closeTo(canvas.top + canvas.height * .075, .001));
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
    expect(jacket.top, closeTo(canvas.top + canvas.height * .075, .001));
    expect(find.byKey(const ValueKey(HomeOutfitPiece.top)), findsNothing);
  });

  test('only a selected conditional midlayer gets its own upper slot', () {
    expect(
      isHomeOutfitMiddleLayer(layer: 'mid', group: 'layer_mid', isCore: false),
      isTrue,
    );
    expect(
      isHomeOutfitMiddleLayer(
        layer: 'mid',
        group: 'upper_body_core',
        isCore: true,
      ),
      isFalse,
    );
  });

  testWidgets(
    'a five-piece outfit keeps jacket, hoodie and tee separately tappable',
    (tester) async {
      const roles = [
        HomeOutfitPiece.outerwear,
        HomeOutfitPiece.midLayer,
        HomeOutfitPiece.top,
        HomeOutfitPiece.shoes,
        HomeOutfitPiece.bottom,
      ];
      HomeOutfitPiece? tapped;
      await tester.pumpWidget(
        MaterialApp(
          home: Center(
            child: SizedBox(
              height: 260,
              width: 180,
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
      var earlierBottom = -1.0;
      for (final role in roles) {
        final target = find.byKey(ValueKey(role));
        final rect = tester.getRect(target);
        if (role != HomeOutfitPiece.bottom && role != HomeOutfitPiece.shoes) {
          expect(rect.top, greaterThan(earlierBottom));
          earlierBottom = rect.bottom;
        }
        await tester.tap(target);
        expect(tapped, role);
      }
      final shoe = tester.getRect(
        find.byKey(const ValueKey(HomeOutfitPiece.shoes)),
      );
      final pants = tester.getRect(
        find.byKey(const ValueKey(HomeOutfitPiece.bottom)),
      );
      final tee = tester.getRect(
        find.byKey(const ValueKey(HomeOutfitPiece.top)),
      );
      expect(shoe.top, greaterThan(pants.bottom));
      expect(shoe.left, greaterThan(tee.right));
    },
  );
}
