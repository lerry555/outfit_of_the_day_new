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
      expect(find.byType(Card), findsNothing);
      expect(tester.takeException(), isNull);
    }
  });
}
