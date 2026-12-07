import 'package:flutter/material.dart';

enum HomeOutfitPiece { top, bottom, shoes, outerwear }

/// One open canvas. The trousers balance the top and shoes; an extra layer
/// sits above the top in the left column without covering its tap target.
class HomeOutfitComposition extends StatelessWidget {
  const HomeOutfitComposition({super.key, required this.pieces});

  final Map<HomeOutfitPiece, Widget> pieces;

  @override
  Widget build(BuildContext context) {
    if (pieces.isEmpty) return const SizedBox.expand();
    return LayoutBuilder(
      builder: (context, constraints) {
        final size = constraints.biggest;
        if (pieces.length == 1) {
          return Center(
            child: SizedBox(
              width: size.width * .76,
              height: size.height * .82,
              child: pieces.values.single,
            ),
          );
        }
        final layered =
            pieces.containsKey(HomeOutfitPiece.outerwear) &&
            pieces.containsKey(HomeOutfitPiece.top);
        final hasBottom = pieces.containsKey(HomeOutfitPiece.bottom);
        final frames = <HomeOutfitPiece, Rect>{
          HomeOutfitPiece.outerwear: Rect.fromLTRB(
            .015,
            layered ? .015 : .075,
            hasBottom ? .55 : .78,
            layered ? .39 : .56,
          ),
          HomeOutfitPiece.top: Rect.fromLTRB(
            .015,
            layered ? .40 : .075,
            hasBottom ? .55 : .78,
            layered ? .755 : .56,
          ),
          HomeOutfitPiece.bottom: const Rect.fromLTRB(.555, .045, .99, .955),
          HomeOutfitPiece.shoes: Rect.fromLTRB(
            .025,
            layered ? .765 : .61,
            hasBottom ? .53 : .76,
            .985,
          ),
        };
        return Stack(
          fit: StackFit.expand,
          children: [
            for (final entry in frames.entries)
              if (pieces[entry.key] case final piece?)
                Positioned.fromRect(
                  key: ValueKey(entry.key),
                  rect: Rect.fromLTRB(
                    entry.value.left * size.width,
                    entry.value.top * size.height,
                    entry.value.right * size.width,
                    entry.value.bottom * size.height,
                  ),
                  child: piece,
                ),
          ],
        );
      },
    );
  }
}
