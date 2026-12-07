import 'package:flutter/material.dart';

enum HomeOutfitPiece { top, bottom, shoes, outerwear }

/// Two balanced rows on an open canvas: upper layers above trousers and shoes.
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
        final hasShoes = pieces.containsKey(HomeOutfitPiece.shoes);
        final hasUpper =
            pieces.containsKey(HomeOutfitPiece.outerwear) ||
            pieces.containsKey(HomeOutfitPiece.top);
        final upperRowBottom = hasBottom || hasShoes ? .49 : .94;
        const lowerRowTop = .52;
        final upperCenter = Rect.fromLTRB(.18, .04, .82, upperRowBottom);
        final frames = <HomeOutfitPiece, Rect>{
          HomeOutfitPiece.outerwear: layered
              ? Rect.fromLTRB(.015, .04, .49, upperRowBottom)
              : upperCenter,
          HomeOutfitPiece.top: layered
              ? Rect.fromLTRB(.525, .07, .985, upperRowBottom)
              : upperCenter,
          HomeOutfitPiece.bottom: Rect.fromLTRB(
            hasShoes ? .07 : .27,
            hasUpper ? lowerRowTop : .20,
            hasShoes ? .47 : .73,
            .98,
          ),
          HomeOutfitPiece.shoes: Rect.fromLTRB(
            hasBottom ? .525 : .20,
            hasUpper ? .66 : .42,
            hasBottom ? .985 : .80,
            .98,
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
